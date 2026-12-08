//! A4 文本层测试：字体加载/中文 shaping/回退/字形缓存生命周期。
//! 系统字体缺失环境具名跳过（打印原因），本 VM 字体齐备时全断言。

use aether_render::text::{err, font_file_exists, GlyphCache, TextEngine};

fn engine(cache: GlyphCache) -> Option<TextEngine> {
    let paths = TextEngine::system_font_candidates();
    for p in &paths {
        if !font_file_exists(p) {
            println!("SKIP: system font missing: {}", p.display());
            return None;
        }
    }
    Some(TextEngine::from_font_files(&paths, cache).expect("load system fonts"))
}

#[test]
fn font_load_report_lists_cjk_and_latin_faces() {
    let Some(engine) = engine(GlyphCache::new(64, 1 << 20)) else {
        return;
    };
    let report = engine.load_report();
    assert_eq!(report.files.len(), 2);
    assert!(
        report.faces.iter().any(|f| f.family.contains("CJK")),
        "CJK face expected: {:?}",
        report.faces.iter().map(|f| &f.family).collect::<Vec<_>>()
    );
    assert!(report.faces.iter().any(|f| f.family.contains("DejaVu")));
}

#[test]
fn missing_font_file_named_error() {
    let paths = vec![std::path::PathBuf::from("/nonexistent/font.ttf")];
    let e = match TextEngine::from_font_files(&paths, GlyphCache::new(8, 1024)) {
        Ok(_) => panic!("missing font must be rejected"),
        Err(e) => e,
    };
    assert_eq!(e.code, err::FONT_NOT_FOUND);
}

#[test]
fn chinese_shaping_produces_real_glyphs() {
    let Some(mut engine) = engine(GlyphCache::new(64, 1 << 20)) else {
        return;
    };
    let shaped = engine
        .shape("以太引擎潮汐信", "Noto Sans CJK SC", 24.0)
        .expect("shape");
    assert_eq!(shaped.glyphs.len(), 7);
    assert_eq!(shaped.missing_glyphs, 0);
    for g in &shaped.glyphs {
        assert!(!g.missing, "glyph must not be .notdef: {g:?}");
        assert!(g.advance > 0.0, "advance must be positive: {g:?}");
        assert!(g.font_family.contains("CJK"), "CJK family: {g:?}");
    }
    // 行宽 = 前进量之和（单行、无断行）。
    let sum: f32 = shaped.glyphs.iter().map(|g| g.advance).sum();
    assert!((shaped.line_widths[0] - sum).abs() < 0.01);
    // 位置单调递增。
    for w in shaped.glyphs.windows(2) {
        assert!(w[1].x > w[0].x);
    }
}

#[test]
fn latin_primary_falls_back_to_cjk_for_han() {
    let Some(mut engine) = engine(GlyphCache::new(64, 1 << 20)) else {
        return;
    };
    // DejaVu Sans 无 CJK 字形（A2 尖峰实测）：Han 必须回退到 CJK 族。
    let shaped = engine.shape("A以太B", "DejaVu Sans", 24.0).expect("shape");
    assert_eq!(shaped.glyphs.len(), 4);
    assert_eq!(shaped.missing_glyphs, 0);
    let han: Vec<_> = shaped
        .glyphs
        .iter()
        .filter(|g| g.cluster_start >= 1 && g.cluster_start < 7)
        .collect();
    assert_eq!(han.len(), 2);
    for g in han {
        assert!(
            g.font_family.contains("CJK"),
            "Han glyph must fall back to CJK font: {g:?}"
        );
        assert!(!g.missing);
    }
    let latin_a = &shaped.glyphs[0];
    assert!(latin_a.font_family.contains("DejaVu"), "{latin_a:?}");
}

#[test]
fn shaping_is_deterministic() {
    let Some(mut engine) = engine(GlyphCache::new(64, 1 << 20)) else {
        return;
    };
    let a = engine
        .shape("中文回退测试abc", "DejaVu Sans", 20.0)
        .expect("a");
    let b = engine
        .shape("中文回退测试abc", "DejaVu Sans", 20.0)
        .expect("b");
    assert_eq!(a.glyphs.len(), b.glyphs.len());
    for (x, y) in a.glyphs.iter().zip(b.glyphs.iter()) {
        assert_eq!(x.glyph_id, y.glyph_id);
        assert_eq!(x.font_family, y.font_family);
        assert_eq!(x.advance, y.advance);
    }
}

#[test]
fn glyph_cache_bounded_with_eviction_and_hits() {
    let Some(mut engine) = engine(GlyphCache::new(8, 1 << 20)) else {
        return;
    };
    let shaped = engine
        .shape(
            "以太引擎潮汐信中文回退测试字体缓存",
            "Noto Sans CJK SC",
            24.0,
        )
        .expect("shape");
    let stats = engine.rasterize(&shaped);
    assert!(stats.entries <= 8, "entries bounded: {stats:?}");
    assert!(stats.evictions >= 1, "evictions expected: {stats:?}");
    assert!(stats.rasterized >= 9, "rasterized: {stats:?}");
    assert_eq!(stats.misses, stats.rasterized + stats.empty_glyphs);
    // 再次光栅化同串：17 个唯一字形 > 容量 8，顺序扫描下 LRU
    // 全未命中是正确行为（scan thrash）；上限仍守。
    let stats2 = engine.rasterize(&shaped);
    assert!(stats2.entries <= 8);
    // 命中路径单独验证：短串（≤容量）二次光栅化应全命中。
    // （A4 集成期修正：原断言以同串二次扫描验命中，场景不成立。）
    let short = engine
        .shape("以太引擎", "Noto Sans CJK SC", 24.0)
        .expect("shape short");
    let before = engine.rasterize(&short);
    let after = engine.rasterize(&short);
    assert!(
        after.hits > before.hits,
        "hits grow on resident glyphs: {after:?}"
    );
    assert!(after.entries <= 8);
    // 字节上限独立生效：极小字节上限下条目被淘汰到字节内。
    // 注：局部变量 engine 遮蔽同名构造器函数，改用全路径调用（A4 集成期修正）
    let Some(mut small) = crate::engine(GlyphCache::new(1024, 64)) else {
        return;
    };
    let stats3 = small.rasterize(&shaped);
    assert!(stats3.bytes <= 64, "bytes bounded: {stats3:?}");
    assert!(stats3.evictions >= 1);
}

#[test]
fn invalid_font_size_named_error() {
    let Some(mut engine) = engine(GlyphCache::new(8, 1024)) else {
        return;
    };
    let e = engine.shape("x", "DejaVu Sans", 0.0).expect_err("size");
    assert_eq!(e.code, err::INVALID_SIZE);
}
