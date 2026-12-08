#!/usr/bin/env python3
"""VN 纹理预处理（A4 证据工具，非产品代码）。

把《潮汐信》开场美术（samples/vn-art/*.webp）解码为
aether-render 登记的 AETHERTEX1 原始纹理格式，供 Rust 离屏
渲染与 TS 对照共用同一像素源。Rust 侧压缩格式解码
（PNG/WebP）为登记未支持面，故证据预处理在工具侧完成解码，
不冒充引擎已支持 WebP。

用法：python3 docs/evidence/g15a-a4/render/vn-prep.py
"""
import pathlib
import struct

from PIL import Image

ROOT = pathlib.Path(__file__).resolve().parents[4]
OUT = pathlib.Path(__file__).resolve().parent

SOURCES = {
    "vn-bg.aethertex": ROOT / "samples/vn-art/bg-lighthouse-interior.webp",
    "vn-sprite.aethertex": ROOT / "samples/vn-art/linxi-sprite.webp",
}


def encode(path: pathlib.Path, img: Image.Image) -> None:
    img = img.convert("RGBA")
    # 证据帧为 640x360，纹理降采样到 1024 长边足够且减小证据体积
    img.thumbnail((1024, 1024), Image.LANCZOS)
    w, h = img.size
    data = b"AETHERTEX1" + struct.pack("<II", w, h) + img.tobytes()
    path.write_bytes(data)
    print(f"{path.name}: {w}x{h} {len(data)} bytes")


def main() -> None:
    for out_name, src in SOURCES.items():
        img = Image.open(src)
        encode(OUT / out_name, img)


if __name__ == "__main__":
    main()
