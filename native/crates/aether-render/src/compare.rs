//! 帧对照统计（预登记容差带见
//! docs/evidence/g15a-a4/render/PREREGISTRATION.md）。
//! 只证明管线逻辑，不证明像素等价；实测偏差如实记录。

use crate::gpu::Frame;

/// 预登记容差带（运行前登记，不得事后放宽）。
pub struct ToleranceBand {
    pub max_mean_abs: f64,
    pub min_pct_within_16: f64,
    pub max_corner_diff: u32,
    pub min_non_background_ratio: f64,
}

pub const PREREGISTERED_BAND: ToleranceBand = ToleranceBand {
    max_mean_abs: 25.0,
    min_pct_within_16: 60.0,
    max_corner_diff: 8,
    min_non_background_ratio: 0.01,
};

/// 两帧偏差统计（RGB 通道，0–255）。
#[derive(Clone, Debug, PartialEq)]
pub struct FrameDiff {
    pub mean_abs: f64,
    pub max_abs: u32,
    pub pct_within_16: f64,
    pub corner_max_diff: u32,
    pub a_non_background: f64,
    pub b_non_background: f64,
    pub within_band: bool,
    pub band_failures: Vec<String>,
}

/// 计算两帧偏差并按预登记带判定。尺寸不一致返回 None。
pub fn compare_frames(a: &Frame, b: &Frame, background_rgb: [u8; 3]) -> Option<FrameDiff> {
    if a.width != b.width || a.height != b.height || a.rgba.len() != b.rgba.len() {
        return None;
    }
    let total = (a.width * a.height) as usize;
    if total == 0 {
        return None;
    }
    let mut sum_abs: u64 = 0;
    let mut max_abs: u32 = 0;
    let mut within: usize = 0;
    for i in 0..total {
        let mut px_max = 0u32;
        for c in 0..3 {
            let d = (a.rgba[i * 4 + c] as i32 - b.rgba[i * 4 + c] as i32).unsigned_abs();
            sum_abs += d as u64;
            if d > px_max {
                px_max = d;
            }
        }
        if px_max > max_abs {
            max_abs = px_max;
        }
        if px_max <= 16 {
            within += 1;
        }
    }
    let mean_abs = sum_abs as f64 / (total * 3) as f64;
    let pct_within_16 = within as f64 / total as f64 * 100.0;
    let w = a.width as usize;
    let corners = [0usize, w - 1, (a.height as usize - 1) * w, total - 1];
    let mut corner_max_diff = 0u32;
    for &ci in &corners {
        for c in 0..3 {
            let d = (a.rgba[ci * 4 + c] as i32 - b.rgba[ci * 4 + c] as i32).unsigned_abs();
            corner_max_diff = corner_max_diff.max(d);
        }
    }
    let a_nb = a.non_background_ratio(background_rgb);
    let b_nb = b.non_background_ratio(background_rgb);
    let band = &PREREGISTERED_BAND;
    let mut failures = Vec::new();
    if mean_abs > band.max_mean_abs {
        failures.push(format!("mean_abs {mean_abs:.2} > {}", band.max_mean_abs));
    }
    if pct_within_16 < band.min_pct_within_16 {
        failures.push(format!(
            "pct_within_16 {pct_within_16:.2} < {}",
            band.min_pct_within_16
        ));
    }
    if corner_max_diff > band.max_corner_diff {
        failures.push(format!(
            "corner_diff {corner_max_diff} > {}",
            band.max_corner_diff
        ));
    }
    if a_nb < band.min_non_background_ratio || b_nb < band.min_non_background_ratio {
        failures.push(format!(
            "non_background a={a_nb:.4} b={b_nb:.4} < {}",
            band.min_non_background_ratio
        ));
    }
    Some(FrameDiff {
        mean_abs,
        max_abs,
        pct_within_16,
        corner_max_diff,
        a_non_background: a_nb,
        b_non_background: b_nb,
        within_band: failures.is_empty(),
        band_failures: failures,
    })
}
