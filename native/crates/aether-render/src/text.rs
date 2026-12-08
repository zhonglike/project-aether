//! 文本层（A4）：cosmic-text 0.19.0 字体加载/中文 shaping/回退 +
//! 有界 LRU 字形缓存（淘汰/上限/统计）。
//!
//! 字体资源：仓库内无 MiSans 文件（A4 实测 find 全仓无 ttf/otf），
//! 本层以显式文件加载系统字体（Noto Sans CJK，SIL OFL 1.1；
//! DejaVu Sans，DejaVu Fonts License）并记录来源与许可证；
//! MiSans 集成待真实字体文件到位后同路径接入（加载接口与字体
//! 无关）。回退链显式构造：主字体缺字形时按脚本回退到 CJK 字体，
//! 缺字（.notdef, glyph_id=0）具名计数、永不 panic。

use std::collections::{HashMap, VecDeque};
use std::path::{Path, PathBuf};

use cosmic_text::{
    Attrs, Buffer, CacheKey, CacheKeyFlags, Fallback, Family, FontSystem, Metrics, Shaping,
    SwashCache,
};
// cosmic-text 0.19 根不重导出 Script；Fallback::script_fallback
// 的参数类型为 unicode_script::Script（A4 集成期修正）。
use unicode_script::Script;

/// 文本错误码。
pub mod err {
    pub const FONT_NOT_FOUND: &str = "TEXT_FONT_NOT_FOUND";
    pub const FONT_LOAD_FAILED: &str = "TEXT_FONT_LOAD_FAILED";
    pub const NO_FONTS: &str = "TEXT_NO_FONTS";
    pub const INVALID_SIZE: &str = "TEXT_INVALID_SIZE";
}

#[derive(Debug, Clone, PartialEq, Eq)]
pub struct TextError {
    pub code: &'static str,
    pub message: String,
}

impl TextError {
    pub fn new(code: &'static str, message: impl Into<String>) -> Self {
        Self {
            code,
            message: message.into(),
        }
    }
}

impl std::fmt::Display for TextError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        write!(f, "{}: {}", self.code, self.message)
    }
}
impl std::error::Error for TextError {}

pub type TextResult<T> = Result<T, TextError>;

/// 已加载字体面摘要（证据与回退断言用）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FaceSummary {
    pub family: String,
    pub post_script_name: String,
    pub source: String,
}

/// 字体加载报告。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct FontLoadReport {
    pub faces: Vec<FaceSummary>,
    pub files: Vec<String>,
}

/// 一个 shaping 后的字形（呈现层消费形状：族名/字形 id/前进量）。
#[derive(Debug, Clone, PartialEq)]
pub struct ShapedGlyph {
    pub cluster_start: usize,
    pub cluster_end: usize,
    pub glyph_id: u16,
    pub font_id: cosmic_text::fontdb::ID,
    pub font_family: String,
    pub font_size: f32,
    pub advance: f32,
    pub x: f32,
    /// glyph_id==0 表示缺字（.notdef）。
    pub missing: bool,
}

/// 一次 shaping 的结果（单行口径：多行按行展开 glyphs 并记录行宽）。
#[derive(Debug, Clone, PartialEq)]
pub struct ShapedText {
    pub text: String,
    pub glyphs: Vec<ShapedGlyph>,
    pub line_widths: Vec<f32>,
    pub missing_glyphs: usize,
}

/// 光栅化后的字形（alpha 掩码 + 放置信息）。
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct CachedGlyph {
    pub width: u32,
    pub height: u32,
    pub left: i32,
    pub top: i32,
    pub alpha: Vec<u8>,
}

impl CachedGlyph {
    pub fn bytes(&self) -> usize {
        self.alpha.len()
    }
}

/// 字形缓存统计。
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq)]
pub struct GlyphCacheStats {
    pub hits: u64,
    pub misses: u64,
    pub evictions: u64,
    pub entries: usize,
    pub bytes: usize,
    pub rasterized: u64,
    pub empty_glyphs: u64,
}

/// 有界 LRU 字形缓存：条目上限与字节上限双约束，超限淘汰最久
/// 未用条目并计数。光栅化走 cosmic-text SwashCache 的 uncached
/// 路径（本缓存是唯一有界层，SwashCache 内部无界缓存不启用）。
pub struct GlyphCache {
    max_entries: usize,
    max_bytes: usize,
    map: HashMap<CacheKey, CachedGlyph>,
    order: VecDeque<CacheKey>,
    swash: SwashCache,
    stats: GlyphCacheStats,
}

impl GlyphCache {
    pub fn new(max_entries: usize, max_bytes: usize) -> Self {
        Self {
            max_entries: max_entries.max(1),
            max_bytes: max_bytes.max(1),
            map: HashMap::new(),
            order: VecDeque::new(),
            swash: SwashCache::new(),
            stats: GlyphCacheStats::default(),
        }
    }

    pub fn stats(&self) -> GlyphCacheStats {
        GlyphCacheStats {
            entries: self.map.len(),
            bytes: self.map.values().map(|g| g.bytes()).sum(),
            ..self.stats
        }
    }

    /// 取字形：命中刷新 LRU 序；未命中光栅化并插入（超限淘汰）。
    /// 空字形（空格等无像素）返回 None 并计数，不占缓存。
    pub fn get_or_rasterize(
        &mut self,
        font_system: &mut FontSystem,
        font_id: cosmic_text::fontdb::ID,
        glyph_id: u16,
        font_size: f32,
    ) -> Option<CachedGlyph> {
        let (key, _, _) = CacheKey::new(
            font_id,
            glyph_id,
            font_size,
            (0.0, 0.0),
            cosmic_text::fontdb::Weight::NORMAL,
            CacheKeyFlags::empty(),
        );
        if let Some(glyph) = self.map.get(&key) {
            self.stats.hits += 1;
            let glyph = glyph.clone();
            self.touch(key);
            return Some(glyph);
        }
        self.stats.misses += 1;
        let image = self.swash.get_image_uncached(font_system, key)?;
        self.stats.rasterized += 1;
        if image.placement.width == 0 || image.placement.height == 0 {
            self.stats.empty_glyphs += 1;
            return None;
        }
        let glyph = CachedGlyph {
            width: image.placement.width,
            height: image.placement.height,
            left: image.placement.left,
            top: image.placement.top,
            alpha: image.data,
        };
        self.insert(key, glyph.clone());
        Some(glyph)
    }

    fn touch(&mut self, key: CacheKey) {
        if let Some(pos) = self.order.iter().position(|k| *k == key) {
            self.order.remove(pos);
        }
        self.order.push_back(key);
    }

    fn insert(&mut self, key: CacheKey, glyph: CachedGlyph) {
        if self.map.insert(key, glyph).is_none() {
            self.order.push_back(key);
        } else {
            self.touch(key);
        }
        // 双上限淘汰：条目数或总字节超限时淘汰最久未用。
        loop {
            let bytes: usize = self.map.values().map(|g| g.bytes()).sum();
            if self.map.len() <= self.max_entries && bytes <= self.max_bytes {
                break;
            }
            let Some(victim) = self.order.pop_front() else {
                break;
            };
            if self.map.remove(&victim).is_some() {
                self.stats.evictions += 1;
            }
        }
    }
}

/// 显式回退链：Han/假名/谚文脚本回退到 CJK 族；通用回退为
/// CJK + DejaVu。族名与本层加载的系统字体对应，确定性可测。
struct AetherFallback;

const CJK_FALLBACK: &[&str] = &["Noto Sans CJK SC", "Noto Sans CJK", "Noto Serif CJK SC"];
const COMMON_FALLBACK: &[&str] = &["Noto Sans CJK SC", "DejaVu Sans", "Noto Sans"];

impl Fallback for AetherFallback {
    fn common_fallback(&self) -> &[&'static str] {
        COMMON_FALLBACK
    }
    fn forbidden_fallback(&self) -> &[&'static str] {
        &[]
    }
    fn script_fallback(&self, script: Script, _locale: &str) -> &[&'static str] {
        match script {
            Script::Han | Script::Hiragana | Script::Katakana | Script::Hangul => CJK_FALLBACK,
            _ => &[],
        }
    }
}

/// 文本引擎：字体系统 + 字形缓存。供 VN/HUD 呈现层消费；
/// shaping 结果不回写权威（呈现层铁律）。
pub struct TextEngine {
    font_system: FontSystem,
    cache: GlyphCache,
    loaded_files: Vec<String>,
}

impl TextEngine {
    /// 以显式字体文件构建（文件缺失/解析失败具名拒绝）。
    pub fn from_font_files(paths: &[PathBuf], cache: GlyphCache) -> TextResult<Self> {
        let mut db = cosmic_text::fontdb::Database::new();
        let mut files = Vec::new();
        for path in paths {
            if !path.exists() {
                return Err(TextError::new(
                    err::FONT_NOT_FOUND,
                    format!("font file not found: {}", path.display()),
                ));
            }
            let before = db.len();
            db.load_font_file(path).map_err(|e| {
                TextError::new(
                    err::FONT_LOAD_FAILED,
                    format!("load {} failed: {e}", path.display()),
                )
            })?;
            if db.len() == before {
                return Err(TextError::new(
                    err::FONT_LOAD_FAILED,
                    format!("no faces parsed from {}", path.display()),
                ));
            }
            files.push(path.display().to_string());
        }
        if db.is_empty() {
            return Err(TextError::new(err::NO_FONTS, "no font faces loaded"));
        }
        db.set_sans_serif_family("DejaVu Sans");
        let font_system = FontSystem::new_with_locale_and_db_and_fallback(
            "zh-CN".to_string(),
            db,
            AetherFallback,
        );
        Ok(Self {
            font_system,
            cache,
            loaded_files: files,
        })
    }

    /// 本机系统字体候选（证据/测试用；缺失即具名失败，不静默降级）。
    pub fn system_font_candidates() -> Vec<PathBuf> {
        vec![
            PathBuf::from("/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc"),
            PathBuf::from("/usr/share/fonts/truetype/dejavu/DejaVuSans.ttf"),
        ]
    }

    pub fn load_report(&self) -> FontLoadReport {
        let faces = self
            .font_system
            .db()
            .faces()
            .map(|f| FaceSummary {
                family: f
                    .families
                    .first()
                    .map(|(name, _)| name.clone())
                    .unwrap_or_default(),
                post_script_name: f.post_script_name.clone(),
                source: match &f.source {
                    cosmic_text::fontdb::Source::File(p) => p.display().to_string(),
                    cosmic_text::fontdb::Source::Binary(_) => "<binary>".to_string(),
                    cosmic_text::fontdb::Source::SharedFile(p, _) => p.display().to_string(),
                },
            })
            .collect();
        FontLoadReport {
            faces,
            files: self.loaded_files.clone(),
        }
    }

    pub fn cache_stats(&self) -> GlyphCacheStats {
        self.cache.stats()
    }

    /// shaping：按主字体族排版，缺字经回退链补齐；返回字形级结果。
    pub fn shape(&mut self, text: &str, family: &str, font_size: f32) -> TextResult<ShapedText> {
        if font_size <= 0.0 {
            return Err(TextError::new(
                err::INVALID_SIZE,
                format!("font_size must be > 0, got {font_size}"),
            ));
        }
        let metrics = Metrics::new(font_size, font_size * 1.4);
        let mut buffer = Buffer::new(&mut self.font_system, metrics);
        buffer.set_size(Some(4096.0), None);
        let attrs = Attrs::new().family(Family::Name(family));
        buffer.set_text(text, &attrs, Shaping::Advanced, None);
        buffer.shape_until_scroll(&mut self.font_system, false);

        let mut glyphs = Vec::new();
        let mut line_widths = Vec::new();
        for run in buffer.layout_runs() {
            line_widths.push(run.line_w);
            for g in run.glyphs {
                let font_family = self
                    .font_system
                    .db()
                    .face(g.font_id)
                    .and_then(|f| f.families.first().map(|(n, _)| n.clone()))
                    .unwrap_or_else(|| "<unknown>".to_string());
                glyphs.push(ShapedGlyph {
                    cluster_start: g.start,
                    cluster_end: g.end,
                    glyph_id: g.glyph_id,
                    font_id: g.font_id,
                    font_family,
                    font_size: g.font_size,
                    advance: g.w,
                    x: g.x,
                    missing: g.glyph_id == 0,
                });
            }
        }
        let missing_glyphs = glyphs.iter().filter(|g| g.missing).count();
        Ok(ShapedText {
            text: text.to_string(),
            glyphs,
            line_widths,
            missing_glyphs,
        })
    }

    /// 光栅化一串 shaping 结果进字形缓存，返回统计快照。
    pub fn rasterize(&mut self, shaped: &ShapedText) -> GlyphCacheStats {
        let jobs: Vec<(cosmic_text::fontdb::ID, u16, f32)> = shaped
            .glyphs
            .iter()
            .map(|g| (g.font_id, g.glyph_id, g.font_size))
            .collect();
        for (font_id, glyph_id, font_size) in jobs {
            self.cache
                .get_or_rasterize(&mut self.font_system, font_id, glyph_id, font_size);
        }
        self.cache.stats()
    }
}

/// 字体文件存在性探针（测试/证据在缺字体环境具名跳过用）。
pub fn font_file_exists(path: &Path) -> bool {
    path.exists()
}
