//! 纹理资产格式与 PNG 写出。
//!
//! 纹理资产格式（A4 登记面）：魔数 `AETHERTEX1` + u32 LE 宽 +
//! u32 LE 高 + RGBA8 像素（行主序，左上原点）。PNG/WebP 等
//! 压缩格式 A4 不解码：具名拒绝 `RENDER_TEXTURE_UNSUPPORTED`
//! 并回退 1×1 白（不冒充已支持；解码器为后续阶段面）。
//!
//! PNG 写出为手写最小编码器（stored DEFLATE 块 + core-types
//! crc32）：无外部依赖、逐字确定性，供离屏证据帧落盘。

use aether_core_types::crc32;

/// 纹理格式不支持/损坏。
pub const ERR_TEXTURE_UNSUPPORTED: &str = "RENDER_TEXTURE_UNSUPPORTED";

pub const TEXTURE_MAGIC: &[u8; 9] = b"AETHERTEX";
const TEXTURE_VERSION: u8 = b'1';

/// 解码后的 RGBA8 纹理。
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct TextureData {
    pub width: u32,
    pub height: u32,
    pub rgba: Vec<u8>,
}

impl TextureData {
    /// 是否含半透明/全透明像素（决定绘制是否进透明通道）。
    pub fn has_transparency(&self) -> bool {
        self.rgba.iter().skip(3).step_by(4).any(|a| *a < 250)
    }

    pub fn white_1x1() -> TextureData {
        TextureData {
            width: 1,
            height: 1,
            rgba: vec![255, 255, 255, 255],
        }
    }

    /// 编码为资产字节（测试/证据预处理用）。
    pub fn encode(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(9 + 1 + 8 + self.rgba.len());
        out.extend_from_slice(TEXTURE_MAGIC);
        out.push(TEXTURE_VERSION);
        out.extend_from_slice(&self.width.to_le_bytes());
        out.extend_from_slice(&self.height.to_le_bytes());
        out.extend_from_slice(&self.rgba);
        out
    }
}

/// 解析纹理资产字节。失败返回具名码（调用方回退白纹理并记录）。
pub fn parse_texture(bytes: &[u8]) -> Result<TextureData, &'static str> {
    if bytes.len() < 18 || &bytes[..9] != TEXTURE_MAGIC || bytes[9] != TEXTURE_VERSION {
        return Err(ERR_TEXTURE_UNSUPPORTED);
    }
    let width = u32::from_le_bytes(bytes[10..14].try_into().unwrap());
    let height = u32::from_le_bytes(bytes[14..18].try_into().unwrap());
    if width == 0 || height == 0 || width > 8192 || height > 8192 {
        return Err(ERR_TEXTURE_UNSUPPORTED);
    }
    let expect = (width as usize)
        .checked_mul(height as usize)
        .and_then(|n| n.checked_mul(4))
        .ok_or(ERR_TEXTURE_UNSUPPORTED)?;
    if bytes.len() - 18 != expect {
        return Err(ERR_TEXTURE_UNSUPPORTED);
    }
    Ok(TextureData {
        width,
        height,
        rgba: bytes[18..].to_vec(),
    })
}

/// RGBA8 → PNG 字节（颜色类型 6，8-bit，filter=None，
/// stored DEFLATE；确定性输出）。
pub fn encode_png_rgba(width: u32, height: u32, rgba: &[u8]) -> Vec<u8> {
    assert_eq!(
        rgba.len(),
        (width as usize) * (height as usize) * 4,
        "rgba length must match dimensions"
    );
    // 原始扫描线：每行 1 字节 filter(0) + RGBA
    let stride = width as usize * 4;
    let mut raw = Vec::with_capacity((stride + 1) * height as usize);
    for y in 0..height as usize {
        raw.push(0u8);
        raw.extend_from_slice(&rgba[y * stride..(y + 1) * stride]);
    }
    let idat = zlib_stored(&raw);
    let mut png = Vec::new();
    png.extend_from_slice(b"\x89PNG\r\n\x1a\n");
    let mut ihdr = Vec::with_capacity(13);
    ihdr.extend_from_slice(&width.to_be_bytes());
    ihdr.extend_from_slice(&height.to_be_bytes());
    ihdr.extend_from_slice(&[8, 6, 0, 0, 0]); // 8-bit RGBA
    write_chunk(&mut png, b"IHDR", &ihdr);
    write_chunk(&mut png, b"IDAT", &idat);
    write_chunk(&mut png, b"IEND", &[]);
    png
}

fn write_chunk(out: &mut Vec<u8>, kind: &[u8; 4], data: &[u8]) {
    out.extend_from_slice(&(data.len() as u32).to_be_bytes());
    out.extend_from_slice(kind);
    out.extend_from_slice(data);
    let mut crc_data = Vec::with_capacity(4 + data.len());
    crc_data.extend_from_slice(kind);
    crc_data.extend_from_slice(data);
    out.extend_from_slice(&crc32(&crc_data).to_be_bytes());
}

/// zlib 流（stored 块，每块 ≤65535B）+ Adler32。
fn zlib_stored(data: &[u8]) -> Vec<u8> {
    let mut out = vec![0x78u8, 0x01u8]; // zlib 头：32K 窗口，无压缩预设
    let mut chunks = data.chunks(65535).peekable();
    if data.is_empty() {
        out.extend_from_slice(&[1, 0, 0, 0xff, 0xff]);
    }
    while let Some(chunk) = chunks.next() {
        let last = chunks.peek().is_none();
        out.push(if last { 1 } else { 0 });
        let len = chunk.len() as u16;
        out.extend_from_slice(&len.to_le_bytes());
        out.extend_from_slice(&(!len).to_le_bytes());
        out.extend_from_slice(chunk);
    }
    out.extend_from_slice(&adler32(data).to_be_bytes());
    out
}

fn adler32(data: &[u8]) -> u32 {
    let mut a: u32 = 1;
    let mut b: u32 = 0;
    for chunk in data.chunks(5552) {
        for &x in chunk {
            a += x as u32;
            b += a;
        }
        a %= 65521;
        b %= 65521;
    }
    (b << 16) | a
}
