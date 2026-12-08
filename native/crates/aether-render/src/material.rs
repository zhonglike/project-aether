//! 材质子集：对齐 TS `packages/renderer/src/material-def.ts` 的
//! PBR 基础面（MaterialDef）与 `materials.ts` 预设表。
//!
//! 纪律（AGENTS.md 保护用户数据）：未知材质字段往返保留
//! （`extra` + `to_value`）；字段类型损坏具名拒绝该字段并回退
//! 预设/默认值（记录 [`MaterialIssue`]，不崩溃、不静默吞掉）；
//! shader graph 字段保留往返但 A4 不执行（登记为未支持面）。

use aether_core_types::{Map, Value};

/// 材质具名问题码：字段类型/取值损坏（回退默认值）。
pub const ERR_MATERIAL_INVALID: &str = "RENDER_MATERIAL_INVALID";
/// 材质具名问题码：shader graph 存在但 A4 不执行（字段保留往返）。
pub const ERR_MATERIAL_GRAPH_UNSUPPORTED: &str = "RENDER_MATERIAL_GRAPH_UNSUPPORTED";

/// 一条材质问题记录（具名，不中断场景构建）。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MaterialIssue {
    pub code: &'static str,
    pub material: String,
    pub message: String,
}

/// sRGB 颜色（0–1，解析自 #rrggbb；线性化在上传时做）。
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Color {
    pub r: f32,
    pub g: f32,
    pub b: f32,
}

impl Color {
    pub const WHITE: Color = Color {
        r: 1.0,
        g: 1.0,
        b: 1.0,
    };
    pub const BLACK: Color = Color {
        r: 0.0,
        g: 0.0,
        b: 0.0,
    };
    /// 渲染缺失洋红（G15A_DESIGN §6.1 既有口径）。
    pub const MAGENTA: Color = Color {
        r: 1.0,
        g: 0.0,
        b: 1.0,
    };

    pub fn parse_hex(s: &str) -> Option<Color> {
        let hex = s.strip_prefix('#')?;
        if hex.len() != 6 || !hex.chars().all(|c| c.is_ascii_hexdigit()) {
            return None;
        }
        let v = u32::from_str_radix(hex, 16).ok()?;
        Some(Color {
            r: ((v >> 16) & 0xff) as f32 / 255.0,
            g: ((v >> 8) & 0xff) as f32 / 255.0,
            b: (v & 0xff) as f32 / 255.0,
        })
    }

    pub fn to_hex(self) -> String {
        let c = |x: f32| (x.clamp(0.0, 1.0) * 255.0).round() as u32;
        format!("#{:02x}{:02x}{:02x}", c(self.r), c(self.g), c(self.b))
    }

    /// sRGB → 线性（着色器在回线性空间工作）。
    pub fn to_linear(self) -> [f32; 3] {
        fn f(x: f32) -> f32 {
            if x <= 0.04045 {
                x / 12.92
            } else {
                ((x + 0.055) / 1.055).powf(2.4)
            }
        }
        [f(self.r), f(self.g), f(self.b)]
    }
}

/// TS `MATERIAL_PRESETS` 对齐表（materials.ts）。
pub struct Preset {
    pub color: &'static str,
    pub metalness: f32,
    pub roughness: f32,
    pub emissive: Option<&'static str>,
    pub emissive_intensity: f32,
}

pub fn preset(name: &str) -> Option<Preset> {
    Some(match name {
        "default" => Preset {
            color: "#b8b8b8",
            metalness: 0.0,
            roughness: 0.85,
            emissive: None,
            emissive_intensity: 0.0,
        },
        "metal" => Preset {
            color: "#d8d8dc",
            metalness: 1.0,
            roughness: 0.25,
            emissive: None,
            emissive_intensity: 0.0,
        },
        "gold" => Preset {
            color: "#e8b64c",
            metalness: 1.0,
            roughness: 0.3,
            emissive: None,
            emissive_intensity: 0.0,
        },
        "plastic" => Preset {
            color: "#4a90d9",
            metalness: 0.0,
            roughness: 0.4,
            emissive: None,
            emissive_intensity: 0.0,
        },
        "wood" => Preset {
            color: "#8a5a33",
            metalness: 0.0,
            roughness: 0.9,
            emissive: None,
            emissive_intensity: 0.0,
        },
        "stone" => Preset {
            color: "#7a7a7a",
            metalness: 0.0,
            roughness: 0.95,
            emissive: None,
            emissive_intensity: 0.0,
        },
        "emissive" => Preset {
            color: "#222222",
            metalness: 0.0,
            roughness: 0.6,
            emissive: Some("#ff7722"),
            emissive_intensity: 2.0,
        },
        "glass" => Preset {
            color: "#cfe8ff",
            metalness: 0.0,
            roughness: 0.05,
            emissive: None,
            emissive_intensity: 0.0,
        },
        _ => return None,
    })
}

/// 材质定义（TS MaterialDef 基础面 + 未知字段保留）。
#[derive(Clone, Debug, PartialEq)]
pub struct MaterialDef {
    pub name: String,
    pub base_color: Color,
    pub metalness: f32,
    pub roughness: f32,
    pub emissive: Color,
    pub emissive_intensity: f32,
    pub opacity: f32,
    pub map_asset_id: Option<String>,
    pub normal_map_asset_id: Option<String>,
    pub roughness_map_asset_id: Option<String>,
    /// 无光照（VN 背景/立绘/UI 面）：着色器直出 baseColor×纹理。
    pub unlit: bool,
    /// 未知字段往返保留（含 graph 原样保留）。
    pub extra: Map<String, Value>,
}

const KNOWN_FIELDS: [&str; 11] = [
    "name",
    "baseColor",
    "color",
    "metalness",
    "roughness",
    "emissive",
    "emissiveIntensity",
    "opacity",
    "mapAssetId",
    "normalMapAssetId",
    "roughnessMapAssetId",
];

impl MaterialDef {
    /// TS `defaultMaterialDef` 对齐：预设命中用预设，否则通用默认；
    /// glass 不透明度 0.35。
    pub fn default_for(name: &str) -> MaterialDef {
        let p = preset(name);
        MaterialDef {
            name: name.to_string(),
            base_color: Color::parse_hex(p.as_ref().map(|p| p.color).unwrap_or("#b8b8b8"))
                .unwrap_or(Color::WHITE),
            metalness: p.as_ref().map(|p| p.metalness).unwrap_or(0.0),
            roughness: p.as_ref().map(|p| p.roughness).unwrap_or(0.85),
            emissive: p
                .as_ref()
                .and_then(|p| p.emissive)
                .and_then(Color::parse_hex)
                .unwrap_or(Color::BLACK),
            emissive_intensity: p.as_ref().map(|p| p.emissive_intensity).unwrap_or(0.0),
            opacity: if name == "glass" { 0.35 } else { 1.0 },
            map_asset_id: None,
            normal_map_asset_id: None,
            roughness_map_asset_id: None,
            unlit: false,
            extra: Map::new(),
        }
    }

    /// 缺失资源洋红材质（具名错误由场景构建记录）。
    pub fn missing_magenta() -> MaterialDef {
        let mut m = MaterialDef::default_for("default");
        m.name = "__missing__".to_string();
        m.base_color = Color::MAGENTA;
        m.emissive = Color::MAGENTA;
        m.emissive_intensity = 0.6;
        m.roughness = 1.0;
        m
    }

    /// 解析场景 settings.materials 中的一条材质（TS
    /// `resolveMaterialDef` 语义：部分字段回退预设/默认，legacy
    /// `color` 作为 baseColor）。损坏字段具名记录并回退。
    pub fn resolve(
        name: &str,
        raw: Option<&Value>,
        issues: &mut Vec<MaterialIssue>,
    ) -> MaterialDef {
        let mut def = MaterialDef::default_for(name);
        let Some(raw) = raw else { return def };
        let Some(obj) = raw.as_object() else {
            issues.push(MaterialIssue {
                code: ERR_MATERIAL_INVALID,
                material: name.to_string(),
                message: "material definition is not an object; defaults used".to_string(),
            });
            return def;
        };
        for (k, v) in obj {
            if !KNOWN_FIELDS.contains(&k.as_str()) {
                def.extra.insert(k.clone(), v.clone());
            }
        }
        if obj.contains_key("graph") {
            issues.push(MaterialIssue {
                code: ERR_MATERIAL_GRAPH_UNSUPPORTED,
                material: name.to_string(),
                message: "shader graph preserved verbatim but not executed in A4".to_string(),
            });
        }
        let mut color_field = |key: &str, slot: &mut Color| {
            if let Some(v) = obj.get(key) {
                match v.as_str().and_then(Color::parse_hex) {
                    Some(c) => *slot = c,
                    None => issues.push(MaterialIssue {
                        code: ERR_MATERIAL_INVALID,
                        material: name.to_string(),
                        message: format!("field {key} is not a #rrggbb color; default kept"),
                    }),
                }
            }
        };
        // baseColor 优先，legacy color 次之（TS 同序）
        if obj.contains_key("baseColor") {
            color_field("baseColor", &mut def.base_color);
        } else if obj.contains_key("color") {
            color_field("color", &mut def.base_color);
        }
        color_field("emissive", &mut def.emissive);
        let mut num_field = |key: &str, slot: &mut f32, lo: f32, hi: f32| {
            if let Some(v) = obj.get(key) {
                match v.as_f64().filter(|x| x.is_finite()) {
                    Some(x) => *slot = (x as f32).clamp(lo, hi),
                    None => issues.push(MaterialIssue {
                        code: ERR_MATERIAL_INVALID,
                        material: name.to_string(),
                        message: format!("field {key} is not a finite number; default kept"),
                    }),
                }
            }
        };
        num_field("metalness", &mut def.metalness, 0.0, 1.0);
        num_field("roughness", &mut def.roughness, 0.0, 1.0);
        num_field("emissiveIntensity", &mut def.emissive_intensity, 0.0, 64.0);
        num_field("opacity", &mut def.opacity, 0.0, 1.0);
        let mut asset_field = |key: &str, slot: &mut Option<String>| {
            if let Some(v) = obj.get(key) {
                match v.as_str() {
                    Some(s) if !s.is_empty() => *slot = Some(s.to_string()),
                    Some(_) => *slot = None,
                    None => issues.push(MaterialIssue {
                        code: ERR_MATERIAL_INVALID,
                        material: name.to_string(),
                        message: format!("field {key} is not a string; ignored"),
                    }),
                }
            }
        };
        asset_field("mapAssetId", &mut def.map_asset_id);
        asset_field("normalMapAssetId", &mut def.normal_map_asset_id);
        asset_field("roughnessMapAssetId", &mut def.roughness_map_asset_id);
        if let Some(v) = obj.get("unlit") {
            def.unlit = v.as_bool().unwrap_or(false);
        }
        def
    }

    /// 往返序列化：已知字段 + extra 原样回写（未知字段不丢）。
    pub fn to_value(&self) -> Value {
        let mut m = Map::new();
        m.insert("name".into(), Value::String(self.name.clone()));
        m.insert("baseColor".into(), Value::String(self.base_color.to_hex()));
        m.insert("metalness".into(), num(self.metalness));
        m.insert("roughness".into(), num(self.roughness));
        m.insert("emissive".into(), Value::String(self.emissive.to_hex()));
        m.insert("emissiveIntensity".into(), num(self.emissive_intensity));
        m.insert("opacity".into(), num(self.opacity));
        if let Some(a) = &self.map_asset_id {
            m.insert("mapAssetId".into(), Value::String(a.clone()));
        }
        if let Some(a) = &self.normal_map_asset_id {
            m.insert("normalMapAssetId".into(), Value::String(a.clone()));
        }
        if let Some(a) = &self.roughness_map_asset_id {
            m.insert("roughnessMapAssetId".into(), Value::String(a.clone()));
        }
        for (k, v) in &self.extra {
            m.entry(k.clone()).or_insert_with(|| v.clone());
        }
        Value::Object(m)
    }

    pub fn is_transparent(&self) -> bool {
        self.opacity < 0.999
    }
}

fn num(x: f32) -> Value {
    let x = if x.is_finite() { x as f64 } else { 0.0 };
    Value::Number(aether_core_types::Number::from_f64(x).expect("finite number"))
}
