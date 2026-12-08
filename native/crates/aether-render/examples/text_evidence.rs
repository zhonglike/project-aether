//! A4 文本证据生成器：shaping 结果与字形缓存统计落盘 JSON
//! （docs/evidence/g15a-a4/text/）。用法：cargo run -p aether-render
//! --example text_evidence -- <输出目录>

use std::path::PathBuf;

use aether_core_types::{canonical_stringify, Map, Value};
use aether_render::text::{GlyphCache, TextEngine};

fn num(v: f64) -> Value {
    serde_json_number(v)
}

fn serde_json_number(v: f64) -> Value {
    // core-types 数字口径：整数值落 i64，其余 f64。
    if v.is_finite() && v.fract() == 0.0 && v.abs() <= 9_007_199_254_740_991.0 {
        Value::Number((v as i64).into())
    } else {
        aether_core_types::Number::from_f64(v)
            .map(Value::Number)
            .unwrap_or(Value::Null)
    }
}

fn main() {
    let out_dir = std::env::args()
        .nth(1)
        .unwrap_or_else(|| "docs/evidence/g15a-a4/text".to_string());
    let out = PathBuf::from(&out_dir);
    std::fs::create_dir_all(&out).expect("create evidence dir");

    let paths = TextEngine::system_font_candidates();
    let mut engine =
        TextEngine::from_font_files(&paths, GlyphCache::new(32, 1 << 20)).expect("load fonts");
    let report = engine.load_report();

    let mut root = Map::new();
    root.insert(
        "cosmicTextVersion".to_string(),
        Value::String("0.19.0".to_string()),
    );
    root.insert(
        "fontFiles".to_string(),
        Value::Array(
            report
                .files
                .iter()
                .map(|f| Value::String(f.clone()))
                .collect(),
        ),
    );
    root.insert(
        "fontLicenses".to_string(),
        Value::Array(vec![
            Value::String("NotoSansCJK-Regular.ttc: SIL OFL 1.1 (fonts-noto-cjk)".to_string()),
            Value::String("DejaVuSans.ttf: DejaVu Fonts License (permissive)".to_string()),
            Value::String(
                "MiSans: no font file in repository (A4 find: no ttf/otf/woff); integration pending real file"
                    .to_string(),
            ),
        ]),
    );
    root.insert(
        "faces".to_string(),
        Value::Array(
            report
                .faces
                .iter()
                .map(|f| {
                    let mut m = Map::new();
                    m.insert("family".to_string(), Value::String(f.family.clone()));
                    m.insert(
                        "postScriptName".to_string(),
                        Value::String(f.post_script_name.clone()),
                    );
                    m.insert("source".to_string(), Value::String(f.source.clone()));
                    Value::Object(m)
                })
                .collect(),
        ),
    );

    let samples: Vec<(&str, &str, f32)> = vec![
        ("以太引擎潮汐信", "Noto Sans CJK SC", 24.0),
        ("中文回退测试", "Noto Sans CJK SC", 24.0),
        ("A以太B", "DejaVu Sans", 24.0),
        ("Hello 世界 123", "DejaVu Sans", 20.0),
        ("潮汐信：好感度 70", "Noto Sans CJK SC", 16.0),
    ];
    let mut shaping = Vec::new();
    for (text, family, size) in &samples {
        let shaped = engine.shape(text, family, *size).expect("shape");
        let glyphs: Vec<Value> = shaped
            .glyphs
            .iter()
            .map(|g| {
                let mut m = Map::new();
                m.insert(
                    "cluster".to_string(),
                    Value::Array(vec![
                        Value::Number((g.cluster_start as u64).into()),
                        Value::Number((g.cluster_end as u64).into()),
                    ]),
                );
                m.insert(
                    "glyphId".to_string(),
                    Value::Number((g.glyph_id as u64).into()),
                );
                m.insert(
                    "fontFamily".to_string(),
                    Value::String(g.font_family.clone()),
                );
                m.insert("advance".to_string(), num(g.advance as f64));
                m.insert("x".to_string(), num(g.x as f64));
                m.insert("missing".to_string(), Value::Bool(g.missing));
                Value::Object(m)
            })
            .collect();
        let mut m = Map::new();
        m.insert("text".to_string(), Value::String(text.to_string()));
        m.insert(
            "primaryFamily".to_string(),
            Value::String(family.to_string()),
        );
        m.insert("fontSize".to_string(), num(*size as f64));
        m.insert(
            "glyphCount".to_string(),
            Value::Number((shaped.glyphs.len() as u64).into()),
        );
        m.insert(
            "missingGlyphs".to_string(),
            Value::Number((shaped.missing_glyphs as u64).into()),
        );
        m.insert(
            "lineWidths".to_string(),
            Value::Array(shaped.line_widths.iter().map(|w| num(*w as f64)).collect()),
        );
        m.insert("glyphs".to_string(), Value::Array(glyphs));
        shaping.push(Value::Object(m));

        let stats = engine.rasterize(&shaped);
        println!(
            "shaped {text:?} primary={family} glyphs={} missing={} cache entries={} bytes={} evictions={}",
            shaped.glyphs.len(),
            shaped.missing_glyphs,
            stats.entries,
            stats.bytes,
            stats.evictions
        );
    }
    root.insert("shaping".to_string(), Value::Array(shaping));
    let shaping_path = out.join("shaping.json");
    std::fs::write(&shaping_path, canonical_stringify(&Value::Object(root)))
        .expect("write shaping.json");
    println!("wrote {}", shaping_path.display());

    // 缓存压力：小容量缓存下重复光栅化长串，记录淘汰轨迹。
    let mut small =
        TextEngine::from_font_files(&paths, GlyphCache::new(8, 4096)).expect("load fonts small");
    let long = small
        .shape(
            "以太引擎潮汐信中文回退测试字体缓存生命周期",
            "Noto Sans CJK SC",
            24.0,
        )
        .expect("shape long");
    let s1 = small.rasterize(&long);
    let s2 = small.rasterize(&long);
    let mut cache = Map::new();
    cache.insert("capacityEntries".to_string(), Value::Number(8u64.into()));
    cache.insert("capacityBytes".to_string(), Value::Number(4096u64.into()));
    for (name, s) in [("afterFirstPass", s1), ("afterSecondPass", s2)] {
        let mut m = Map::new();
        m.insert("hits".to_string(), Value::Number(s.hits.into()));
        m.insert("misses".to_string(), Value::Number(s.misses.into()));
        m.insert("evictions".to_string(), Value::Number(s.evictions.into()));
        m.insert(
            "entries".to_string(),
            Value::Number((s.entries as u64).into()),
        );
        m.insert("bytes".to_string(), Value::Number((s.bytes as u64).into()));
        m.insert("rasterized".to_string(), Value::Number(s.rasterized.into()));
        m.insert(
            "emptyGlyphs".to_string(),
            Value::Number(s.empty_glyphs.into()),
        );
        cache.insert(name.to_string(), Value::Object(m));
    }
    let cache_path = out.join("cache-stats.json");
    std::fs::write(&cache_path, canonical_stringify(&Value::Object(cache)))
        .expect("write cache-stats.json");
    println!("wrote {}", cache_path.display());
}
