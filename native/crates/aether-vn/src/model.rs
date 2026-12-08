//! VN 故事模型（格式 v1）Rust 镜像。
//!
//! TS 对照：`packages/visual-novel/src/model.ts`。故事为纯 JSON；未知字段
//! 在原始 `Value` 中保留（引擎级前向兼容规则），运行时只读已知字段。
//! 表现层字段（transition/particles/motion/filter/quake/flash/choice
//! image/voice/se/sfx/speed/bgmLoop/bgmFadeMs 等）与 TS 核心运行时一致：
//! 作为数据原样保留并经 view 暴露，渲染/播放由表现层负责（本包不渲染）。

use std::collections::BTreeMap;

use serde_json::Value;

pub const VN_FORMAT_VERSION: i64 = 1;

pub mod caps {
    pub const STORY_BYTES: usize = 4 * 1024 * 1024;
    pub const SCENES: usize = 1000;
    pub const LINES_PER_SCENE: usize = 5000;
    pub const CHOICES_PER_SCENE: usize = 16;
    pub const CHARACTERS: usize = 64;
    pub const EXPRESSIONS_PER_CHARACTER: usize = 32;
    pub const BACKLOG_ENTRIES: usize = 500;
    pub const SAVE_SLOTS: usize = 12;
}

pub const VN_RULE_PATTERNS: [&str; 4] = ["gradient-down", "gradient-right", "blinds", "circle"];

/// 标志值（TS `VnFlagValue = number | string | boolean`）。
#[derive(Debug, Clone, PartialEq)]
pub enum FlagValue {
    Num(f64),
    Str(String),
    Bool(bool),
}

impl FlagValue {
    pub fn from_value(v: &Value) -> Option<Self> {
        match v {
            Value::Number(n) => n.as_f64().map(FlagValue::Num),
            Value::String(s) => Some(FlagValue::Str(s.clone())),
            Value::Bool(b) => Some(FlagValue::Bool(*b)),
            _ => None,
        }
    }

    pub fn to_value(&self) -> Value {
        match self {
            FlagValue::Num(n) => serde_json::Number::from_f64(*n)
                .map(Value::Number)
                .unwrap_or(Value::Null),
            FlagValue::Str(s) => Value::String(s.clone()),
            FlagValue::Bool(b) => Value::Bool(*b),
        }
    }

    /// JS `Number(value)` 强转语义（flags.ts 真值表）：bool→1/0；
    /// 字符串按 JS 数值字面规则（修剪空白、空串→0、0x 十六进制、
    /// Infinity）；无法解析→NaN。
    pub fn js_number(&self) -> f64 {
        match self {
            FlagValue::Num(n) => *n,
            FlagValue::Bool(b) => {
                if *b {
                    1.0
                } else {
                    0.0
                }
            }
            FlagValue::Str(s) => js_number_from_str(s),
        }
    }
}

pub fn js_number_from_str(s: &str) -> f64 {
    let t = s.trim();
    if t.is_empty() {
        return 0.0;
    }
    match t {
        "Infinity" | "+Infinity" => return f64::INFINITY,
        "-Infinity" => return f64::NEG_INFINITY,
        _ => {}
    }
    if let Some(hex) = t.strip_prefix("0x").or_else(|| t.strip_prefix("0X")) {
        if let Ok(n) = i64::from_str_radix(hex, 16) {
            return n as f64;
        }
        return f64::NAN;
    }
    t.parse::<f64>().unwrap_or(f64::NAN)
}

/// 声明式标志条件（TS `VnCondition`）。
#[derive(Debug, Clone, PartialEq)]
pub enum Condition {
    Cmp {
        flag: String,
        op: CmpOp,
        value: FlagValue,
    },
    Test {
        flag: String,
        op: TestOp,
    },
    All(Vec<Condition>),
    Any(Vec<Condition>),
    Not(Box<Condition>),
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum CmpOp {
    Eq,
    Ne,
    Gt,
    Gte,
    Lt,
    Lte,
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum TestOp {
    Truthy,
    Falsy,
    Set,
    Unset,
}

impl Condition {
    /// 按 TS `evalCondition` 的判别顺序解析：all → any → not → flag/op。
    /// 形状非法时返回 None（校验层负责具名报错；运行时对非法条件按
    /// TS 未定义行为处理为「不成立」，与 TS 对畸形数据的宽容面一致地
    /// 不抛错——合法故事由 validateStory 前置把关）。
    pub fn from_value(v: &Value) -> Option<Self> {
        let obj = v.as_object()?;
        if let Some(all) = obj.get("all") {
            let items = all.as_array()?;
            let mut out = Vec::new();
            for c in items {
                out.push(Condition::from_value(c)?);
            }
            return Some(Condition::All(out));
        }
        if let Some(any) = obj.get("any") {
            let items = any.as_array()?;
            let mut out = Vec::new();
            for c in items {
                out.push(Condition::from_value(c)?);
            }
            return Some(Condition::Any(out));
        }
        if let Some(not) = obj.get("not") {
            return Some(Condition::Not(Box::new(Condition::from_value(not)?)));
        }
        let flag = obj.get("flag")?.as_str()?.to_string();
        let op = obj.get("op")?.as_str()?;
        match op {
            "truthy" => Some(Condition::Test {
                flag,
                op: TestOp::Truthy,
            }),
            "falsy" => Some(Condition::Test {
                flag,
                op: TestOp::Falsy,
            }),
            "set" => Some(Condition::Test {
                flag,
                op: TestOp::Set,
            }),
            "unset" => Some(Condition::Test {
                flag,
                op: TestOp::Unset,
            }),
            "eq" | "ne" | "gt" | "gte" | "lt" | "lte" => {
                let value = FlagValue::from_value(obj.get("value")?)?;
                let op = match op {
                    "eq" => CmpOp::Eq,
                    "ne" => CmpOp::Ne,
                    "gt" => CmpOp::Gt,
                    "gte" => CmpOp::Gte,
                    "lt" => CmpOp::Lt,
                    _ => CmpOp::Lte,
                };
                Some(Condition::Cmp { flag, op, value })
            }
            _ => None,
        }
    }
}

#[derive(Debug, Clone, PartialEq)]
pub struct FlagEffect {
    pub flag: String,
    pub add: bool,
    pub value: FlagValue,
}

pub fn effects_from_value(v: Option<&Value>) -> Vec<FlagEffect> {
    let mut out = Vec::new();
    if let Some(arr) = v.and_then(|x| x.as_array()) {
        for e in arr {
            let (Some(flag), Some(value)) = (
                e.get("flag").and_then(|x| x.as_str()),
                e.get("value").and_then(FlagValue::from_value),
            ) else {
                continue;
            };
            out.push(FlagEffect {
                flag: flag.to_string(),
                add: e.get("op").and_then(|x| x.as_str()) == Some("add"),
                value,
            });
        }
    }
    out
}

#[derive(Debug, Clone, PartialEq)]
pub struct SpritePlacement {
    pub character: String,
    pub expression: String,
    pub position: String,
    pub dress: Option<String>,
    /// motion/filter 等表现字段原样保留。
    pub raw: Value,
}

fn sprites_from_value(v: Option<&Value>) -> Option<Vec<SpritePlacement>> {
    let arr = v?.as_array()?;
    let mut out = Vec::new();
    for sp in arr {
        out.push(SpritePlacement {
            character: sp
                .get("character")
                .and_then(|x| x.as_str())
                .unwrap_or_default()
                .to_string(),
            expression: sp
                .get("expression")
                .and_then(|x| x.as_str())
                .unwrap_or_default()
                .to_string(),
            position: sp
                .get("position")
                .and_then(|x| x.as_str())
                .unwrap_or_default()
                .to_string(),
            dress: sp.get("dress").and_then(|x| x.as_str()).map(String::from),
            raw: sp.clone(),
        });
    }
    Some(out)
}

#[derive(Debug, Clone)]
pub struct Line {
    pub speaker: Option<String>,
    pub text_key: String,
    pub text: Option<String>,
    /// voice 原始值（string 或 locale→path 对象），voice_for 解析用。
    pub voice: Option<Value>,
    pub sprites: Option<Vec<SpritePlacement>>,
    pub unlock_cg: Option<String>,
    pub effects: Vec<FlagEffect>,
    pub label: Option<String>,
    pub when: Option<Condition>,
    pub cond_group: Option<String>,
    pub else_of: bool,
    pub call: Option<String>,
    pub is_return: bool,
    pub macro_name: Option<String>,
    pub raw: Value,
}

impl Line {
    pub fn from_value(v: &Value) -> Self {
        Line {
            speaker: v.get("speaker").and_then(|x| x.as_str()).map(String::from),
            text_key: v
                .get("textKey")
                .and_then(|x| x.as_str())
                .unwrap_or_default()
                .to_string(),
            text: v.get("text").and_then(|x| x.as_str()).map(String::from),
            voice: v.get("voice").cloned(),
            sprites: sprites_from_value(v.get("sprites")),
            unlock_cg: v.get("unlockCg").and_then(|x| x.as_str()).map(String::from),
            effects: effects_from_value(v.get("effects")),
            label: v.get("label").and_then(|x| x.as_str()).map(String::from),
            when: v.get("when").and_then(Condition::from_value),
            cond_group: v
                .get("condGroup")
                .and_then(|x| x.as_str())
                .map(String::from),
            else_of: v.get("elseOf").and_then(|x| x.as_bool()) == Some(true),
            call: v.get("call").and_then(|x| x.as_str()).map(String::from),
            is_return: v.get("return").and_then(|x| x.as_bool()) == Some(true),
            macro_name: v.get("macro").and_then(|x| x.as_str()).map(String::from),
            raw: v.clone(),
        }
    }
}

#[derive(Debug, Clone)]
pub struct Choice {
    pub text_key: String,
    pub text: Option<String>,
    pub target: String,
    pub condition: Option<Condition>,
    pub effects: Vec<FlagEffect>,
    pub raw: Value,
}

impl Choice {
    fn from_value(v: &Value) -> Self {
        Choice {
            text_key: v
                .get("textKey")
                .and_then(|x| x.as_str())
                .unwrap_or_default()
                .to_string(),
            text: v.get("text").and_then(|x| x.as_str()).map(String::from),
            target: v
                .get("target")
                .and_then(|x| x.as_str())
                .unwrap_or_default()
                .to_string(),
            condition: v.get("condition").and_then(Condition::from_value),
            effects: effects_from_value(v.get("effects")),
            raw: v.clone(),
        }
    }
}

#[derive(Debug, Clone)]
pub struct Region {
    pub x: f64,
    pub y: f64,
    pub w: f64,
    pub h: f64,
    pub target: String,
    pub condition: Option<Condition>,
    pub effects: Vec<FlagEffect>,
}

#[derive(Debug, Clone, PartialEq)]
pub enum Bgm {
    /// 字段缺席：保持上一曲（TS `undefined`）。
    Absent,
    /// 显式 null：停乐。
    Null,
    Track(String),
}

#[derive(Debug, Clone)]
pub struct Movie {
    pub src: String,
    pub skippable: bool,
}

#[derive(Debug, Clone)]
pub struct Scene {
    pub id: String,
    pub chapter_key: Option<String>,
    pub background: Option<String>,
    pub bgm: Bgm,
    pub movie: Option<Movie>,
    pub regions: Vec<Region>,
    pub sprites: Vec<SpritePlacement>,
    pub lines: Vec<Line>,
    pub choices: Vec<Choice>,
    pub next: Option<String>,
    pub ending: Option<String>,
    pub unlock_cg: Option<String>,
    pub raw: Value,
}

impl Scene {
    fn from_value(v: &Value) -> Self {
        let bgm = match v.get("bgm") {
            None => Bgm::Absent,
            Some(Value::Null) => Bgm::Null,
            Some(Value::String(s)) => Bgm::Track(s.clone()),
            Some(_) => Bgm::Absent,
        };
        let movie = v.get("movie").and_then(|m| {
            m.get("src").and_then(|x| x.as_str()).map(|src| Movie {
                src: src.to_string(),
                skippable: m
                    .get("skippable")
                    .and_then(|x| x.as_bool())
                    .unwrap_or(false),
            })
        });
        let mut regions = Vec::new();
        if let Some(arr) = v.get("regions").and_then(|x| x.as_array()) {
            for r in arr {
                let num = |k: &str| r.get(k).and_then(|x| x.as_f64()).unwrap_or(0.0);
                regions.push(Region {
                    x: num("x"),
                    y: num("y"),
                    w: num("w"),
                    h: num("h"),
                    target: r
                        .get("target")
                        .and_then(|x| x.as_str())
                        .unwrap_or_default()
                        .to_string(),
                    condition: r.get("condition").and_then(Condition::from_value),
                    effects: effects_from_value(r.get("effects")),
                });
            }
        }
        Scene {
            id: v
                .get("id")
                .and_then(|x| x.as_str())
                .unwrap_or_default()
                .to_string(),
            chapter_key: v
                .get("chapterKey")
                .and_then(|x| x.as_str())
                .map(String::from),
            background: v
                .get("background")
                .and_then(|x| x.as_str())
                .map(String::from),
            bgm,
            movie,
            regions,
            sprites: sprites_from_value(v.get("sprites")).unwrap_or_default(),
            lines: v
                .get("lines")
                .and_then(|x| x.as_array())
                .map(|a| a.iter().map(Line::from_value).collect())
                .unwrap_or_default(),
            choices: v
                .get("choices")
                .and_then(|x| x.as_array())
                .map(|a| a.iter().map(Choice::from_value).collect())
                .unwrap_or_default(),
            next: v.get("next").and_then(|x| x.as_str()).map(String::from),
            ending: v.get("ending").and_then(|x| x.as_str()).map(String::from),
            unlock_cg: v.get("unlockCg").and_then(|x| x.as_str()).map(String::from),
            raw: v.clone(),
        }
    }
}

#[derive(Debug, Clone)]
pub struct LayeredCharacter {
    pub base: String,
    pub faces: BTreeMap<String, String>,
    pub dress: Option<String>,
    pub blink_face: Option<String>,
    pub blink_every_ms: Option<f64>,
}

#[derive(Debug, Clone)]
pub struct Character {
    pub id: String,
    pub name_key: String,
    pub expressions: BTreeMap<String, String>,
    pub layered: Option<LayeredCharacter>,
    pub color: Option<String>,
}

impl Character {
    /// 有效表情名集合：expressions ∪ layered.faces（validate.ts 口径）。
    pub fn expression_names(&self) -> Vec<String> {
        let mut names: Vec<String> = self.expressions.keys().cloned().collect();
        if let Some(l) = &self.layered {
            for f in l.faces.keys() {
                names.push(f.clone());
            }
        }
        names
    }
}

#[derive(Debug, Clone)]
pub struct Ending {
    pub id: String,
    pub title_key: String,
    pub kind: String,
}

#[derive(Debug, Clone)]
pub struct Cg {
    pub id: String,
    pub title_key: String,
    pub asset: String,
}

#[derive(Debug, Clone)]
pub struct Macro {
    pub params: Vec<String>,
    pub lines: Vec<Value>,
}

#[derive(Debug, Clone)]
pub struct Story {
    pub format_version: i64,
    pub id: String,
    pub title_key: String,
    pub version: String,
    pub start_scene: String,
    pub characters: Vec<Character>,
    pub scenes: Vec<Scene>,
    pub endings: Vec<Ending>,
    pub cgs: Vec<Cg>,
    pub macros: BTreeMap<String, Macro>,
    pub assets: Vec<String>,
    pub raw: Value,
}

impl Story {
    pub fn from_value(v: &Value) -> Self {
        let str_of = |o: &Value, k: &str| {
            o.get(k)
                .and_then(|x| x.as_str())
                .unwrap_or_default()
                .to_string()
        };
        let mut characters = Vec::new();
        if let Some(arr) = v.get("characters").and_then(|x| x.as_array()) {
            for c in arr {
                let mut expressions = BTreeMap::new();
                if let Some(obj) = c.get("expressions").and_then(|x| x.as_object()) {
                    for (k, val) in obj {
                        if let Some(s) = val.as_str() {
                            expressions.insert(k.clone(), s.to_string());
                        }
                    }
                }
                let layered = c.get("layered").and_then(|l| {
                    let base = l.get("base").and_then(|x| x.as_str())?.to_string();
                    let mut faces = BTreeMap::new();
                    if let Some(obj) = l.get("faces").and_then(|x| x.as_object()) {
                        for (k, val) in obj {
                            if let Some(s) = val.as_str() {
                                faces.insert(k.clone(), s.to_string());
                            }
                        }
                    }
                    Some(LayeredCharacter {
                        base,
                        faces,
                        dress: l.get("dress").and_then(|x| x.as_str()).map(String::from),
                        blink_face: l
                            .get("blinkFace")
                            .and_then(|x| x.as_str())
                            .map(String::from),
                        blink_every_ms: l.get("blinkEveryMs").and_then(|x| x.as_f64()),
                    })
                });
                characters.push(Character {
                    id: str_of(c, "id"),
                    name_key: str_of(c, "nameKey"),
                    expressions,
                    layered,
                    color: c.get("color").and_then(|x| x.as_str()).map(String::from),
                });
            }
        }
        let mut macros = BTreeMap::new();
        if let Some(obj) = v.get("macros").and_then(|x| x.as_object()) {
            for (name, m) in obj {
                macros.insert(
                    name.clone(),
                    Macro {
                        params: m
                            .get("params")
                            .and_then(|x| x.as_array())
                            .map(|a| {
                                a.iter()
                                    .filter_map(|p| p.as_str().map(String::from))
                                    .collect()
                            })
                            .unwrap_or_default(),
                        lines: m
                            .get("lines")
                            .and_then(|x| x.as_array())
                            .cloned()
                            .unwrap_or_default(),
                    },
                );
            }
        }
        Story {
            format_version: v
                .get("formatVersion")
                .and_then(|x| x.as_f64())
                .map(|n| n as i64)
                .unwrap_or(0),
            id: str_of(v, "id"),
            title_key: str_of(v, "titleKey"),
            version: str_of(v, "version"),
            start_scene: str_of(v, "startScene"),
            characters,
            scenes: v
                .get("scenes")
                .and_then(|x| x.as_array())
                .map(|a| a.iter().map(Scene::from_value).collect())
                .unwrap_or_default(),
            endings: v
                .get("endings")
                .and_then(|x| x.as_array())
                .map(|a| {
                    a.iter()
                        .map(|e| Ending {
                            id: str_of(e, "id"),
                            title_key: str_of(e, "titleKey"),
                            kind: str_of(e, "kind"),
                        })
                        .collect()
                })
                .unwrap_or_default(),
            cgs: v
                .get("cgs")
                .and_then(|x| x.as_array())
                .map(|a| {
                    a.iter()
                        .map(|c| Cg {
                            id: str_of(c, "id"),
                            title_key: str_of(c, "titleKey"),
                            asset: str_of(c, "asset"),
                        })
                        .collect()
                })
                .unwrap_or_default(),
            macros,
            assets: v
                .get("assets")
                .and_then(|x| x.as_array())
                .map(|a| {
                    a.iter()
                        .filter_map(|p| p.as_str().map(String::from))
                        .collect()
                })
                .unwrap_or_default(),
            raw: v.clone(),
        }
    }

    pub fn scene(&self, id: &str) -> Option<&Scene> {
        self.scenes.iter().find(|s| s.id == id)
    }
}

/// 解析跳转目标："sceneId" 或 "sceneId:label"（TS `parseTarget`）。
pub fn parse_target(target: &str) -> (String, Option<String>) {
    match target.find(':') {
        None => (target.to_string(), None),
        Some(i) => (target[..i].to_string(), Some(target[i + 1..].to_string())),
    }
}

/// UTF-16 代码单元序比较（JS `Array.sort()` 默认序），供已读/解锁集合
/// 排序与 TS 逐字一致。
pub fn cmp_utf16(a: &str, b: &str) -> std::cmp::Ordering {
    a.encode_utf16().cmp(b.encode_utf16())
}

pub fn sort_utf16(items: &mut [String]) {
    items.sort_by(|a, b| cmp_utf16(a, b));
}
