#!/usr/bin/env python3
"""A4 Rust/TS 帧对照统计（证据工具）。

统计口径与 aether-render::compare 逐项一致（MAD、逐像素
最大通道差≤16 占比、角点差、非背景占比），容差带为预登记值
（docs/evidence/g15a-a4/render/PREREGISTRATION.md），运行后
不得放宽。PNG 解码用 PIL（Rust 侧无 PNG 解码依赖，登记）。

用法：python3 native/tools/render-compare/compare.py
产出：docs/evidence/g15a-a4/render/comparison.json
"""
import json
import pathlib

from PIL import Image

ROOT = pathlib.Path(__file__).resolve().parents[3]
OUT = ROOT / "docs/evidence/g15a-a4/render"
BG = (0x10, 0x13, 0x18)

BAND = {
    "maxMeanAbs": 25.0,
    "minPctWithin16": 60.0,
    "maxCornerDiff": 8,
    "minNonBackgroundRatio": 0.01,
}

PAIRS = [
    ("slice-a-adventure", "slice-a-adventure.png", "ts-slice-a-adventure.png"),
    ("slice-b-harbor-loop", "slice-b-harbor-loop.png", "ts-slice-b-harbor-loop.png"),
    ("slice-c-vn-background", "slice-c-vn-background.png", "ts-slice-c-vn-background.png"),
]


def load_rgba(path: pathlib.Path):
    img = Image.open(path).convert("RGBA")
    return img.size, img.tobytes()


def non_background_ratio(rgba: bytes) -> float:
    total = len(rgba) // 4
    non = 0
    for i in range(total):
        d = (
            abs(rgba[i * 4] - BG[0])
            + abs(rgba[i * 4 + 1] - BG[1])
            + abs(rgba[i * 4 + 2] - BG[2])
        )
        if d > 24:
            non += 1
    return non / total


def compare(a_path: pathlib.Path, b_path: pathlib.Path) -> dict:
    (aw, ah), a = load_rgba(a_path)
    (bw, bh), b = load_rgba(b_path)
    assert (aw, ah) == (bw, bh), f"size mismatch {a_path} vs {b_path}"
    total = aw * ah
    sum_abs = 0
    max_abs = 0
    within = 0
    for i in range(total):
        px_max = 0
        for c in range(3):
            d = abs(a[i * 4 + c] - b[i * 4 + c])
            sum_abs += d
            px_max = max(px_max, d)
        max_abs = max(max_abs, px_max)
        if px_max <= 16:
            within += 1
    mean_abs = sum_abs / (total * 3)
    pct_within_16 = within / total * 100.0
    corners = [0, aw - 1, (ah - 1) * aw, total - 1]
    corner_max = 0
    for ci in corners:
        for c in range(3):
            corner_max = max(corner_max, abs(a[ci * 4 + c] - b[ci * 4 + c]))
    a_nb = non_background_ratio(a)
    b_nb = non_background_ratio(b)
    failures = []
    if mean_abs > BAND["maxMeanAbs"]:
        failures.append(f"mean_abs {mean_abs:.2f} > {BAND['maxMeanAbs']}")
    if pct_within_16 < BAND["minPctWithin16"]:
        failures.append(f"pct_within_16 {pct_within_16:.2f} < {BAND['minPctWithin16']}")
    if corner_max > BAND["maxCornerDiff"]:
        failures.append(f"corner_diff {corner_max} > {BAND['maxCornerDiff']}")
    if a_nb < BAND["minNonBackgroundRatio"] or b_nb < BAND["minNonBackgroundRatio"]:
        failures.append(
            f"non_background rust={a_nb:.4f} ts={b_nb:.4f} < {BAND['minNonBackgroundRatio']}"
        )
    return {
        "meanAbs": round(mean_abs, 3),
        "maxAbs": max_abs,
        "pctWithin16": round(pct_within_16, 3),
        "cornerMaxDiff": corner_max,
        "rustNonBackground": round(a_nb, 4),
        "tsNonBackground": round(b_nb, 4),
        "withinPreregisteredBand": not failures,
        "bandFailures": failures,
    }


def main() -> None:
    result = {
        "evidenceClass": "L1 software rendering comparison (SwiftShader both sides); GPU NOT VERIFIED",
        "preregisteredBand": BAND,
        "preregistration": "docs/evidence/g15a-a4/render/PREREGISTRATION.md",
        "slices": {},
    }
    for name, rust_png, ts_png in PAIRS:
        stats = compare(OUT / rust_png, OUT / ts_png)
        stats["rustPng"] = rust_png
        stats["tsPng"] = ts_png
        result["slices"][name] = stats
        print(
            f"{name}: meanAbs={stats['meanAbs']} pctWithin16={stats['pctWithin16']} "
            f"corner={stats['cornerMaxDiff']} withinBand={stats['withinPreregisteredBand']}"
        )
    (OUT / "comparison.json").write_text(
        json.dumps(result, indent=2, ensure_ascii=False) + "\n"
    )
    print("comparison.json written")


if __name__ == "__main__":
    main()
