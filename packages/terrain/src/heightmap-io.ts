// Heightmap import/export (M1): 16-bit grayscale PNG + JSON.
// Minimal PNG codec (node:zlib) — encoder writes filter-0 rows; decoder
// handles all PNG filters for 16-bit and 8-bit grayscale.
import { deflateSync, inflateSync } from 'node:zlib';
import { crc32 } from '@aether/engine-core';
import type { TerrainGrid } from '@aether/engine-core';
import { gridToArray, gridFromArray } from '@aether/engine-core';

const PNG_SIG = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);

function chunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const body = Buffer.concat([Buffer.from(type, 'ascii'), data]);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(crc32(body), 0);
  return Buffer.concat([len, body, crc]);
}

export interface HeightmapExport {
  png: Buffer;
  minHeight: number;
  maxHeight: number;
  width: number;
  depth: number;
}

/** Encode heights as a 16-bit grayscale PNG (linear min..max mapping). */
export function exportHeightmapPng(grid: TerrainGrid): HeightmapExport {
  const heights = gridToArray(grid);
  let min = Infinity, max = -Infinity;
  for (const h of heights) { if (h < min) min = h; if (h > max) max = h; }
  const range = max - min || 1;
  const rowBytes = 1 + grid.width * 2;
  const raw = Buffer.alloc(rowBytes * grid.depth);
  for (let z = 0; z < grid.depth; z++) {
    raw[z * rowBytes] = 0; // filter: none
    for (let x = 0; x < grid.width; x++) {
      const v = Math.round(((heights[z * grid.width + x]! - min) / range) * 65535);
      raw.writeUInt16BE(v, z * rowBytes + 1 + x * 2);
    }
  }
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(grid.width, 0);
  ihdr.writeUInt32BE(grid.depth, 4);
  ihdr[8] = 16; // bit depth
  ihdr[9] = 0;  // color type: grayscale
  const png = Buffer.concat([
    PNG_SIG,
    chunk('IHDR', ihdr),
    chunk('IDAT', deflateSync(raw)),
    chunk('IEND', Buffer.alloc(0)),
  ]);
  return { png, minHeight: min, maxHeight: max, width: grid.width, depth: grid.depth };
}

function paeth(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a), pb = Math.abs(p - b), pc = Math.abs(p - c);
  return pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
}

/** Decode a grayscale PNG (8/16-bit) into normalized [0,1] samples. */
export function decodeHeightmapPng(png: Buffer): { width: number; depth: number; samples: number[] } {
  if (png.length < 8 || !png.subarray(0, 8).equals(PNG_SIG)) throw new Error('not a PNG file');
  let off = 8;
  let width = 0, depth = 0, bitDepth = 0, colorType = -1;
  const idat: Buffer[] = [];
  while (off + 12 <= png.length) {
    const len = png.readUInt32BE(off);
    const type = png.subarray(off + 4, off + 8).toString('ascii');
    const data = png.subarray(off + 8, off + 8 + len);
    if (type === 'IHDR') {
      width = data.readUInt32BE(0); depth = data.readUInt32BE(4);
      bitDepth = data[8]!; colorType = data[9]!;
    } else if (type === 'IDAT') idat.push(Buffer.from(data));
    else if (type === 'IEND') break;
    off += 12 + len;
  }
  if (colorType !== 0 || (bitDepth !== 8 && bitDepth !== 16)) {
    throw new Error(`unsupported heightmap PNG (colorType ${colorType}, bitDepth ${bitDepth}); need grayscale 8/16-bit`);
  }
  const raw = inflateSync(Buffer.concat(idat));
  const bpp = bitDepth / 8;
  const rowBytes = width * bpp;
  const out = Buffer.alloc(rowBytes * depth);
  for (let z = 0; z < depth; z++) {
    const filter = raw[z * (rowBytes + 1)]!;
    const src = raw.subarray(z * (rowBytes + 1) + 1, (z + 1) * (rowBytes + 1));
    const dst = out.subarray(z * rowBytes, (z + 1) * rowBytes);
    const prev = z > 0 ? out.subarray((z - 1) * rowBytes, z * rowBytes) : null;
    for (let i = 0; i < rowBytes; i++) {
      const a = i >= bpp ? dst[i - bpp]! : 0;
      const b = prev ? prev[i]! : 0;
      const c = prev && i >= bpp ? prev[i - bpp]! : 0;
      let v = src[i]!;
      if (filter === 1) v = (v + a) & 0xff;
      else if (filter === 2) v = (v + b) & 0xff;
      else if (filter === 3) v = (v + Math.floor((a + b) / 2)) & 0xff;
      else if (filter === 4) v = (v + paeth(a, b, c)) & 0xff;
      else if (filter !== 0) throw new Error(`unsupported PNG filter ${filter}`);
      dst[i] = v;
    }
  }
  const samples: number[] = new Array(width * depth);
  for (let i = 0; i < width * depth; i++) {
    samples[i] = bitDepth === 16 ? out.readUInt16BE(i * 2) / 65535 : out[i]! / 255;
  }
  return { width, depth, samples };
}

/** Import a heightmap PNG into a grid with explicit height range. */
export function importHeightmapPng(png: Buffer, cellSize: number, minHeight: number, maxHeight: number, originX = 0, originZ = 0): TerrainGrid {
  const { width, depth, samples } = decodeHeightmapPng(png);
  const heights = samples.map((s) => minHeight + s * (maxHeight - minHeight));
  return gridFromArray(width, depth, cellSize, originX, originZ, heights);
}

/** JSON heightmap export (lossless). */
export function exportHeightmapJson(grid: TerrainGrid): string {
  return JSON.stringify({
    aetherHeightmap: 1,
    width: grid.width, depth: grid.depth, cellSize: grid.cellSize,
    originX: grid.originX, originZ: grid.originZ,
    heights: gridToArray(grid),
  });
}

export function importHeightmapJson(json: string): TerrainGrid {
  const data = JSON.parse(json) as Record<string, unknown>;
  if (data['aetherHeightmap'] !== 1) throw new Error('not an Aether heightmap JSON');
  const width = data['width'] as number, depth = data['depth'] as number;
  const heights = data['heights'] as number[];
  if (!Array.isArray(heights) || heights.length !== width * depth) throw new Error('heightmap heights length mismatch');
  return gridFromArray(width, depth, data['cellSize'] as number, data['originX'] as number, data['originZ'] as number, heights);
}
