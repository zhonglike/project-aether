// M2 format-matrix tests: fixtures are generated programmatically (real bytes).
import { describe, it, expect, beforeEach } from 'vitest';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deflateSync } from 'node:zlib';
import { createHash } from 'node:crypto';
import { crc32 } from '@aether/engine-core';
import { AssetPipeline } from '../src/import.js';
import { detectFormat } from '../src/detect.js';
import { validateAsset } from '../src/validate.js';
import { makeThumbnail, waveformThumbnail } from '../src/thumbnail.js';
import { AssetWatcher } from '../src/watch.js';
import { writeFile } from 'node:fs/promises';

// ---- fixture builders ---------------------------------------------------------

function buildGlb(): Uint8Array {
  // One triangle: 3 vertices, indices 0,1,2
  const positions = new Float32Array([0, 0, 0, 1, 0, 0, 0, 1, 0]);
  const indices = new Uint16Array([0, 1, 2]);
  const bin = Buffer.concat([Buffer.from(positions.buffer), Buffer.from(indices.buffer)]);
  const json = {
    asset: { version: '2.0' },
    scene: 0,
    scenes: [{ nodes: [0] }],
    nodes: [{ mesh: 0, name: 'tri' }],
    meshes: [{ primitives: [{ attributes: { POSITION: 0 }, indices: 1 }] }],
    accessors: [
      { bufferView: 0, componentType: 5126, count: 3, type: 'VEC3', min: [0, 0, 0], max: [1, 1, 0] },
      { bufferView: 1, componentType: 5123, count: 3, type: 'SCALAR' },
    ],
    bufferViews: [
      { buffer: 0, byteOffset: 0, byteLength: 36 },
      { buffer: 0, byteOffset: 36, byteLength: 6 },
    ],
    buffers: [{ byteLength: bin.length }],
  };
  const jsonBuf = Buffer.from(JSON.stringify(json));
  const pad = (b: Buffer, byte: number) => {
    const rem = b.length % 4;
    return rem === 0 ? b : Buffer.concat([b, Buffer.alloc(4 - rem, byte)]);
  };
  const jsonPadded = pad(jsonBuf, 0x20);
  const binPadded = pad(bin, 0x00);
  const total = 12 + 8 + jsonPadded.length + 8 + binPadded.length;
  const out = Buffer.alloc(total);
  out.writeUInt32LE(0x46546c67, 0);
  out.writeUInt32LE(2, 4);
  out.writeUInt32LE(total, 8);
  out.writeUInt32LE(jsonPadded.length, 12);
  out.writeUInt32LE(0x4e4f534a, 16);
  jsonPadded.copy(out, 20);
  const binStart = 20 + jsonPadded.length;
  out.writeUInt32LE(binPadded.length, binStart);
  out.writeUInt32LE(0x004e4942, binStart + 4);
  binPadded.copy(out, binStart + 8);
  return new Uint8Array(out);
}

// Minimal real EBML/WebM: header with DocType, Segment with Info,
// Tracks and one Cluster. Sizes use single-byte vint (payload < 127).
function ebmlElement(id: number[], payload: Buffer): Buffer {
  return Buffer.concat([Buffer.from(id), Buffer.from([0x80 | payload.length]), payload]);
}
function buildWebm(docType = 'webm'): Uint8Array {
  const header = ebmlElement([0x1a, 0x45, 0xdf, 0xa3], Buffer.concat([
    ebmlElement([0x42, 0x86], Buffer.from([1])), // DocTypeVersion
    ebmlElement([0x42, 0x82], Buffer.from(docType, 'ascii')), // DocType
  ]));
  const segment = ebmlElement([0x18, 0x53, 0x80, 0x67], Buffer.concat([
    ebmlElement([0x15, 0x49, 0xa9, 0x66], Buffer.alloc(4)), // Info
    ebmlElement([0x16, 0x54, 0xae, 0x6b], ebmlElement([0xae], Buffer.alloc(8))), // Tracks > TrackEntry
    ebmlElement([0x1f, 0x43, 0xb6, 0x75], ebmlElement([0xa3], Buffer.alloc(16, 1))), // Cluster > SimpleBlock
  ]));
  return new Uint8Array(Buffer.concat([header, segment]));
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(new Uint8Array(Buffer.concat([typeBuf, data]))), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function buildPng(width = 4, height = 3): Uint8Array {
  const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  const raw = Buffer.alloc(height * (1 + width * 4));
  for (let y = 0; y < height; y++) {
    raw[y * (1 + width * 4)] = 0;
    for (let x = 0; x < width; x++) {
      const o = y * (1 + width * 4) + 1 + x * 4;
      raw[o] = 200; raw[o + 1] = 100; raw[o + 2] = 50; raw[o + 3] = 255;
    }
  }
  const idat = deflateSync(raw);
  return new Uint8Array(Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', idat), pngChunk('IEND', Buffer.alloc(0))]));
}

function buildWav(seconds = 0.25, sampleRate = 8000): Uint8Array {
  const samples = Math.floor(seconds * sampleRate);
  const data = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i++) {
    data.writeInt16LE(Math.round(Math.sin((i / sampleRate) * 440 * 2 * Math.PI) * 16000), i * 2);
  }
  const header = Buffer.alloc(44);
  header.write('RIFF', 0);
  header.writeUInt32LE(36 + data.length, 4);
  header.write('WAVE', 8);
  header.write('fmt ', 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(data.length, 40);
  return new Uint8Array(Buffer.concat([header, data]));
}

function buildStlBinary(): Uint8Array {
  const buf = Buffer.alloc(84 + 50);
  buf.writeUInt32LE(1, 80);
  const verts = [0, 0, 0, 1, 0, 0, 0, 1, 0];
  verts.forEach((val, i) => buf.writeFloatLE(val, 84 + 12 + i * 4));
  return new Uint8Array(buf);
}

const OBJ_TEXT = `# test cube-ish
mtllib cube.mtl
v 0 0 0
v 1 0 0
v 1 1 0
v 0 1 0
vn 0 0 1
vt 0 0
f 1/1/1 2/1/1 3/1/1
f 1/1/1 3/1/1 4/1/1
`;

// ---- tests ----------------------------------------------------------------------

describe('M2 format detection', () => {
  it('detects all native formats by magic bytes', () => {
    expect(detectFormat(buildGlb(), 'a.glb')).toBe('glb');
    expect(detectFormat(buildPng(), 'a.png')).toBe('png');
    expect(detectFormat(buildWav(), 'a.wav')).toBe('wav');
    expect(detectFormat(buildStlBinary(), 'a.stl')).toBe('stl');
    expect(detectFormat(new TextEncoder().encode(OBJ_TEXT), 'a.obj')).toBe('obj');
    expect(detectFormat(new TextEncoder().encode('{"asset":{"version":"2.0"}}'), 'a.gltf')).toBe('gltf');
  });

  it('detects WebM/MP4 video containers; Matroska stays unknown', () => {
    const webm = buildWebm();
    expect(detectFormat(webm, 'op.webm')).toBe('webm');
    expect(validateAsset('webm', webm).ok).toBe(true);
    const mkv = new Uint8Array(256);
    mkv.set([0x1a, 0x45, 0xdf, 0xa3], 0);
    mkv.set(new TextEncoder().encode('matroska'), 40);
    expect(detectFormat(mkv, 'movie.mkv')).toBe('unknown');
    const box = (type: string, payload: number) => {
      const b = new Uint8Array(8 + payload);
      new DataView(b.buffer).setUint32(0, 8 + payload);
      b.set(new TextEncoder().encode(type), 4);
      return b;
    };
    const ftyp = box('ftyp', 16);
    ftyp.set(new TextEncoder().encode('isom'), 8);
    ftyp.set(new TextEncoder().encode('isomiso2'), 16);
    const mp4 = new Uint8Array([...ftyp, ...box('moov', 0), ...box('mdat', 4)]);
    expect(detectFormat(mp4, 'clip.mp4')).toBe('mp4');
    expect(validateAsset('mp4', mp4).ok).toBe(true);
  });
});

describe('M2 validation', () => {
  it('valid GLB passes with mesh metadata and bounds', () => {
    const r = validateAsset('glb', buildGlb());
    expect(r.ok).toBe(true);
    expect(r.metadata['vertices']).toBe(3);
    expect(r.metadata['triangles']).toBe(1);
    expect((r.metadata['bounds'] as { max: number[] }).max).toEqual([1, 1, 0]);
  });

  it('truncated GLB rejected with specific reason', () => {
    const glb = buildGlb();
    const r = validateAsset('glb', glb.subarray(0, glb.length - 10));
    expect(r.ok).toBe(false);
    expect(r.errors.join(' ')).toMatch(/length|overruns/);
  });

  it('GLB with out-of-range accessor rejected', () => {
    const glb = buildGlb();
    const text = new TextDecoder().decode(glb);
    // Corrupt: change POSITION accessor index 0 -> 9 in JSON (same length)
    const idx = text.indexOf('"POSITION":0');
    const corrupted = new Uint8Array(glb);
    corrupted[idx + 11] = '9'.charCodeAt(0);
    const r = validateAsset('glb', corrupted);
    expect(r.ok).toBe(false);
    expect(r.errors.join(' ')).toMatch(/out of range/);
  });

  it('GLB chunk walk: extension chunk legal; trailing/duplicate/misplaced/missing-BIN rejected', () => {
    const glb = Buffer.from(buildGlb());
    const jsonLen = glb.readUInt32LE(12);
    const jsonChunk = glb.subarray(12, 20 + jsonLen);
    const binChunk = glb.subarray(20 + jsonLen);
    const assemble = (...chunks: Buffer[]) => {
      const total = 12 + chunks.reduce((sum, c) => sum + c.length, 0);
      const out = Buffer.alloc(total);
      out.writeUInt32LE(0x46546c67, 0);
      out.writeUInt32LE(2, 4);
      out.writeUInt32LE(total, 8);
      let at = 12;
      for (const c of chunks) { c.copy(out, at); at += c.length; }
      return new Uint8Array(out);
    };
    const chunk = (type: number, payload: Buffer) => {
      const out = Buffer.alloc(8 + payload.length);
      out.writeUInt32LE(payload.length, 0);
      out.writeUInt32LE(type, 4);
      payload.copy(out, 8);
      return out;
    };
    const ext = chunk(0x12345678, Buffer.from([1, 2, 3, 4]));
    // Unknown extension chunk after BIN is ignored per spec.
    const withExt = validateAsset('glb', assemble(jsonChunk, binChunk, ext));
    expect(withExt.ok).toBe(true);
    expect(withExt.metadata['chunks']).toBe(3);
    // Trailing garbage that is not a whole chunk.
    expect(validateAsset('glb', assemble(jsonChunk, binChunk, Buffer.from([0, 0, 0, 0]))).errors.join(' '))
      .toMatch(/truncated chunk header/);
    // Duplicate JSON / BIN buried after an extension chunk.
    expect(validateAsset('glb', assemble(jsonChunk, binChunk, jsonChunk)).errors.join(' '))
      .toMatch(/duplicate JSON/);
    expect(validateAsset('glb', assemble(jsonChunk, ext, binChunk)).errors.join(' '))
      .toMatch(/not the second chunk/);
    // Chunk length not a multiple of 4 (padding included in length).
    const badLen = Buffer.from(jsonChunk);
    badLen.writeUInt32LE(jsonLen - 1, 0);
    expect(validateAsset('glb', assemble(badLen, binChunk)).errors.join(' '))
      .toMatch(/not a multiple of 4/);
    // Embedded buffer declared but BIN chunk absent / too short.
    expect(validateAsset('glb', assemble(jsonChunk)).errors.join(' '))
      .toMatch(/no BIN chunk/);
    const shortBin = Buffer.from(binChunk.subarray(0, binChunk.length - 4));
    shortBin.writeUInt32LE(binChunk.readUInt32LE(0) - 4, 0);
    expect(validateAsset('glb', assemble(jsonChunk, shortBin)).errors.join(' '))
      .toMatch(/exceeds BIN chunk/);
    // JSON without asset.version (same-length corruption).
    const noVersion = Buffer.from(glb);
    const vIdx = noVersion.indexOf('"version"');
    noVersion[vIdx + 7] = 'X'.charCodeAt(0);
    expect(validateAsset('glb', new Uint8Array(noVersion)).errors.join(' '))
      .toMatch(/missing asset\.version/);
  });

  it('OBJ reports mtllib dependency; bad face index rejected', () => {
    const ok = validateAsset('obj', new TextEncoder().encode(OBJ_TEXT));
    expect(ok.ok).toBe(true);
    expect(ok.dependencies).toEqual(['cube.mtl']);
    const bad = validateAsset('obj', new TextEncoder().encode('v 0 0 0\nf 1 2 3\n'));
    expect(bad.ok).toBe(false);
    expect(bad.errors.join(' ')).toMatch(/references vertex 2/);
  });

  it('OBJ validation agrees with the importer: uv/normal and negative indices checked, tabs legal', () => {
    const enc = (s: string) => new TextEncoder().encode(s);
    const base = 'v 0 0 0\nv 1 0 0\nv 0 1 0\nvt 0 0\nvn 0 0 1\n';
    // uv/normal fields were previously unchecked: these passed validation
    // and only failed later inside parseObj.
    expect(validateAsset('obj', enc(`${base}f 1/9/1 2/1/1 3/1/1\n`)).errors.join(' ')).toMatch(/references uv 9/);
    expect(validateAsset('obj', enc(`${base}f 1/1/9 2/1/1 3/1/1\n`)).errors.join(' ')).toMatch(/references normal 9/);
    expect(validateAsset('obj', enc(`${base}f 1/x/1 2/1/1 3/1/1\n`)).ok).toBe(false);
    // Negative relative indices are legal in range, rejected out of range.
    expect(validateAsset('obj', enc(`${base}f -3/-1/-1 -2/-1/-1 -1/-1/-1\n`)).ok).toBe(true);
    expect(validateAsset('obj', enc(`${base}f -4 1 2\n`)).errors.join(' ')).toMatch(/references vertex -4/);
    // Tab-separated statements are legal OBJ; they used to count as no
    // vertices/faces at all. Multiple mtllib libraries split into deps.
    const tabbed = validateAsset('obj', enc('mtllib a.mtl b.mtl\nv\t0 0 0\nv\t1 0 0\nv\t0 1 0\nf\t1 2 3\n'));
    expect(tabbed.ok).toBe(true);
    expect(tabbed.dependencies).toEqual(['a.mtl', 'b.mtl']);
  });

  it('OBJ validation rejects malformed coordinates the importer rejects', () => {
    const enc = (s: string) => new TextEncoder().encode(s);
    const tail = 'v 1 0 0\nv 0 1 0\nf 1 2 3\n';
    // Malformed/missing/non-finite v, vn, vt fields used to count as
    // defined and only fail inside parseObj.
    expect(validateAsset('obj', enc(`v a b c\n${tail}`)).errors.join(' ')).toMatch(/vertex at line 1 has invalid coordinates/);
    expect(validateAsset('obj', enc(`v 0 0\n${tail}`)).ok).toBe(false);
    expect(validateAsset('obj', enc(`v 0 0 1e999\n${tail}`)).ok).toBe(false);
    expect(validateAsset('obj', enc(`v 0 0 0\nvn 0 x 1\n${tail}`)).errors.join(' ')).toMatch(/normal at line 2/);
    expect(validateAsset('obj', enc(`v 0 0 0\nvt\n${tail}`)).errors.join(' ')).toMatch(/uv at line 2/);
    expect(validateAsset('obj', enc(`v 0 0 0\nvt 0.5 nope\n${tail}`)).ok).toBe(false);
    // Legal forms the importer accepts stay legal: single-coordinate
    // vt (v defaults to 0) and a 4th w field on v (ignored).
    expect(validateAsset('obj', enc(`v 0 0 0 1\nvt 0.5\n${tail}`)).ok).toBe(true);
  });

  it('PNG: valid passes with dims; CRC corruption rejected', () => {
    const png = buildPng(7, 5);
    const ok = validateAsset('png', png);
    expect(ok.ok).toBe(true);
    expect(ok.metadata['width']).toBe(7);
    expect(ok.metadata['height']).toBe(5);
    const corrupted = new Uint8Array(png);
    corrupted[20] = corrupted[20]! ^ 0xff; // flip width byte -> CRC mismatch
    const r = validateAsset('png', corrupted);
    expect(r.ok).toBe(false);
    expect(r.errors.join(' ')).toMatch(/CRC/);
  });

  it('PNG: illegal depth/color combos, bad methods, missing IDAT/PLTE and chunk CRC rejected', () => {
    const sig = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const ihdr = (bitDepth: number, colorType: number, extra: Partial<Record<number, number>> = {}) => {
      const b = Buffer.alloc(13);
      b.writeUInt32BE(2, 0);
      b.writeUInt32BE(2, 4);
      b[8] = bitDepth;
      b[9] = colorType;
      for (const [i, v] of Object.entries(extra)) b[Number(i)] = v!;
      return pngChunk('IHDR', b);
    };
    const idat = pngChunk('IDAT', deflateSync(Buffer.alloc(64)));
    const iend = pngChunk('IEND', Buffer.alloc(0));
    const png = (...chunks: Buffer[]) => new Uint8Array(Buffer.concat([sig, ...chunks]));
    // Legal combos stay legal: grayscale depth 1, palette depth 8 with PLTE.
    expect(validateAsset('png', png(ihdr(1, 0), idat, iend)).ok).toBe(true);
    const palette = validateAsset('png', png(ihdr(8, 3), pngChunk('PLTE', Buffer.from([255, 0, 0])), idat, iend));
    expect(palette.ok).toBe(true);
    // Truecolor at depth 1 and palette at depth 16 are not legal PNGs.
    expect(validateAsset('png', png(ihdr(1, 2), idat, iend)).errors.join(' ')).toMatch(/not legal for color type 2/);
    expect(validateAsset('png', png(ihdr(16, 3), idat, iend)).errors.join(' ')).toMatch(/not legal for color type 3/);
    // Compression/filter are 0-only; interlace is 0 or 1.
    expect(validateAsset('png', png(ihdr(8, 6, { 10: 1 }), idat, iend)).errors.join(' ')).toMatch(/compression method/);
    expect(validateAsset('png', png(ihdr(8, 6, { 11: 1 }), idat, iend)).errors.join(' ')).toMatch(/filter method/);
    expect(validateAsset('png', png(ihdr(8, 6, { 12: 2 }), idat, iend)).errors.join(' ')).toMatch(/interlace method/);
    expect(validateAsset('png', png(ihdr(8, 6, { 12: 1 }), idat, iend)).ok).toBe(true);
    // No image data at all, and palette data with no palette.
    expect(validateAsset('png', png(ihdr(8, 6), iend)).errors.join(' ')).toMatch(/no IDAT/);
    expect(validateAsset('png', png(ihdr(8, 3), idat, iend)).errors.join(' ')).toMatch(/before any PLTE/);
    expect(validateAsset('png', png(ihdr(8, 3), pngChunk('PLTE', Buffer.from([1, 2])), idat, iend)).errors.join(' '))
      .toMatch(/PLTE length 2/);
    // A corrupted IDAT CRC is caught, not just IHDR's.
    const corrupt = png(ihdr(8, 6), idat, iend);
    corrupt[corrupt.length - 13] = corrupt[corrupt.length - 13]! ^ 0xff; // last IDAT CRC byte
    expect(validateAsset('png', corrupt).errors.join(' ')).toMatch(/chunk IDAT CRC/);
    // Second IHDR and non-empty IEND are structural errors.
    expect(validateAsset('png', png(ihdr(8, 6), ihdr(8, 6), idat, iend)).errors.join(' ')).toMatch(/second IHDR/);
    expect(validateAsset('png', png(ihdr(8, 6), idat, pngChunk('IEND', Buffer.from([0])))).errors.join(' '))
      .toMatch(/IEND chunk has non-zero length/);
    // tRNS counts as alpha for truecolor.
    const trns = validateAsset('png', png(ihdr(8, 2), pngChunk('tRNS', Buffer.alloc(6)), idat, iend));
    expect(trns.ok).toBe(true);
    expect(trns.metadata['hasAlpha']).toBe(true);
  });

  it('JPEG: fill bytes and standalone markers legal; short/zero-component SOF and SOS-first rejected', () => {
    // SOF0 segment for a 16x8 frame; len includes its own 2 bytes.
    const sof = (len: number, components: number) => [
      0xff, 0xc0, (len >> 8) & 0xff, len & 0xff, 8, 0, 8, 0, 16, components,
      ...Array.from({ length: components * 3 }, () => 0x11),
    ];
    const valid = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 4, 1, 2, ...sof(17, 3), 0xff, 0xd9]);
    const ok = validateAsset('jpeg', valid);
    expect(ok.ok).toBe(true);
    expect(ok.metadata).toMatchObject({ width: 16, height: 8, components: 3, progressive: false });
    // 0xFF fill bytes before a marker are legal padding.
    const fill = new Uint8Array([0xff, 0xd8, 0xff, 0xff, 0xff, ...sof(17, 3).slice(1), 0xff, 0xd9]);
    expect(validateAsset('jpeg', fill).ok).toBe(true);
    // TEM / RST0 are standalone markers with no length field.
    const standalone = new Uint8Array([0xff, 0xd8, 0xff, 0xd0, 0xff, 0x01, ...sof(17, 3), 0xff, 0xd9]);
    expect(validateAsset('jpeg', standalone).ok).toBe(true);
    // Short SOF: dimensions would be read from bytes after the segment.
    const shortSof = new Uint8Array([0xff, 0xd8, 0xff, 0xc0, 0, 4, 8, 0, 8, 0, 16, 3, 0xff, 0xd9]);
    const short = validateAsset('jpeg', shortSof);
    expect(short.ok).toBe(false);
    expect(short.errors.join(' ')).toMatch(/SOF segment too small/);
    // Zero components, and a length that disagrees with the count.
    const zeroComp = validateAsset('jpeg', new Uint8Array([0xff, 0xd8, ...sof(8, 0), 0xff, 0xd9]));
    expect(zeroComp.ok).toBe(false);
    expect(zeroComp.errors.join(' ')).toMatch(/zero components/);
    const badLen = validateAsset('jpeg', new Uint8Array([0xff, 0xd8, ...sof(14, 3), 0xff, 0xd9]));
    expect(badLen.ok).toBe(false);
    expect(badLen.errors.join(' ')).toMatch(/does not match 3 components/);
    // SOS before any SOF: marker-like bytes in scan data are not a frame.
    const sosFirst = new Uint8Array([0xff, 0xd8, 0xff, 0xda, 0, 4, 1, 2, ...sof(17, 3), 0xff, 0xd9]);
    const sos = validateAsset('jpeg', sosFirst);
    expect(sos.ok).toBe(false);
    expect(sos.errors.join(' ')).toMatch(/SOS marker before any SOF/);
  });

  it('G2 sprite sheet: slicing metadata recorded; ill-fitting sheet rejected by name', () => {
    const png = buildPng(64, 32);
    const sheet = {
      frameWidth: 32, frameHeight: 32, columns: 2, rows: 1,
      animations: [{ name: 'idle', frames: [0, 1], fps: 4, loop: true }],
    };
    const ok = validateAsset('png', png, sheet);
    expect(ok.ok).toBe(true);
    const meta = ok.metadata['spriteSheet'] as { frameCount: number; animations: { name: string; frames: number }[] };
    expect(meta.frameCount).toBe(2);
    expect(meta.animations.map((a) => a.name)).toEqual(['idle']);
    expect(meta.animations[0]!.frames).toBe(2);
    // Sheet wider than the image: named rejection.
    const bad = validateAsset('png', png, { ...sheet, columns: 3 });
    expect(bad.ok).toBe(false);
    expect(bad.errors.join(' ')).toMatch(/columns|width/);
    // Animation referencing a missing frame: named rejection.
    const badAnim = validateAsset('png', png, {
      ...sheet, animations: [{ name: 'x', frames: [0, 7], fps: 4, loop: true }],
    });
    expect(badAnim.ok).toBe(false);
    expect(badAnim.errors.join(' ')).toMatch(/frame 7/);
    // Sheet metadata on a non-image asset: named rejection.
    const notImage = validateAsset('wav', buildWav(0.1, 8000), sheet);
    expect(notImage.ok).toBe(false);
    expect(notImage.errors.join(' ')).toMatch(/requires an image/);
  });

  it('WAV metadata: duration computed from data chunk', () => {
    const r = validateAsset('wav', buildWav(0.5, 8000));
    expect(r.ok).toBe(true);
    expect(r.metadata['sampleRate']).toBe(8000);
    expect(r.metadata['durationSec']).toBeCloseTo(0.5, 2);
  });

  it('WAV structural defects are named rejections, never throws or silent passes', () => {
    const chunk = (id: string, data: Buffer): Buffer => {
      const h = Buffer.alloc(8);
      h.write(id);
      h.writeUInt32LE(data.length, 4);
      return Buffer.concat([h, data, ...(data.length % 2 ? [Buffer.alloc(1)] : [])]);
    };
    const wav = (...chunks: Buffer[]): Uint8Array => {
      const body = Buffer.concat([Buffer.from('WAVE'), ...chunks]);
      const h = Buffer.alloc(8);
      h.write('RIFF');
      h.writeUInt32LE(body.length, 4);
      return new Uint8Array(Buffer.concat([h, body]));
    };
    const fmt = (bits = 16, blockAlign = 2, byteRate = 16000): Buffer => {
      const f = Buffer.alloc(16);
      f.writeUInt16LE(1, 0);
      f.writeUInt16LE(1, 2);
      f.writeUInt32LE(8000, 4);
      f.writeUInt32LE(byteRate, 8);
      f.writeUInt16LE(blockAlign, 12);
      f.writeUInt16LE(bits, 14);
      return chunk('fmt ', f);
    };
    const data = chunk('data', Buffer.alloc(100));
    expect(validateAsset('wav', wav(fmt(), data)).ok).toBe(true);
    // No data chunk / empty data / zero bits-per-sample used to pass
    // with durationSec 0.
    expect(validateAsset('wav', wav(fmt())).errors.join(' ')).toMatch(/data chunk missing/);
    expect(validateAsset('wav', wav(fmt(), chunk('data', Buffer.alloc(0)))).errors.join(' ')).toMatch(/data chunk is empty/);
    expect(validateAsset('wav', wav(fmt(0), data)).errors.join(' ')).toMatch(/bitsPerSample/);
    // A short fmt chunk used to read sampleRate/bits from the next
    // chunk's header and pass with garbage metadata.
    const shortFmt = chunk('fmt ', Buffer.from([1, 0, 1, 0]));
    expect(validateAsset('wav', wav(shortFmt, data)).errors.join(' ')).toMatch(/fmt chunk too small/);
    // A truncated fmt chunk used to throw a DataView RangeError out of
    // the validator instead of returning a rejection.
    const truncated = wav(fmt(), data).subarray(0, 24);
    expect(() => validateAsset('wav', truncated)).not.toThrow();
    expect(validateAsset('wav', truncated).errors.join(' ')).toMatch(/RIFF size .* exceeds file length/);
    // An overrunning unknown chunk used to silently hide the data
    // chunk after it and still pass.
    const junkHeader = Buffer.alloc(8);
    junkHeader.write('JUNK');
    junkHeader.writeUInt32LE(999999, 4);
    const overrun = wav(fmt(), Buffer.concat([junkHeader, Buffer.alloc(4)]), data);
    expect(validateAsset('wav', overrun).errors.join(' ')).toMatch(/chunk 'JUNK' truncated/);
    // The RIFF size used to be ignored entirely: chunks past the
    // declared RIFF end were read as part of the stream.
    const riffCut = Buffer.from(wav(fmt(), data));
    riffCut.writeUInt32LE(4 + 24, 4); // WAVE + fmt chunk only
    expect(validateAsset('wav', riffCut).errors.join(' ')).toMatch(/data chunk missing/);
    // Streaming recorders leave the RIFF size as 0xFFFFFFFF; that
    // placeholder means "to EOF" and stays valid.
    const streaming = Buffer.from(wav(fmt(), data));
    streaming.writeUInt32LE(0xffffffff, 4);
    expect(validateAsset('wav', streaming).ok).toBe(true);
    // Trailing bytes inside the RIFF that cannot hold a chunk
    // header used to be silently ignored.
    expect(validateAsset('wav', wav(fmt(), data, Buffer.from([1, 2, 3]))).errors.join(' ')).toMatch(/truncated chunk header/);
    // A second fmt/data used to silently overwrite the first.
    expect(validateAsset('wav', wav(fmt(), fmt(), data)).errors.join(' ')).toMatch(/second fmt chunk/);
    expect(validateAsset('wav', wav(fmt(), data, data)).errors.join(' ')).toMatch(/second data chunk/);
    // PCM fmt arithmetic must agree with itself, and the audio
    // must end on a whole sample frame.
    expect(validateAsset('wav', wav(fmt(16, 4), data)).errors.join(' ')).toMatch(/blockAlign 4 does not match/);
    expect(validateAsset('wav', wav(fmt(16, 2, 12345), data)).errors.join(' ')).toMatch(/byteRate 12345 does not match/);
    expect(validateAsset('wav', wav(fmt(), chunk('data', Buffer.alloc(101)))).errors.join(' ')).toMatch(/not a whole number of 2-byte sample frames/);
  });

  it('WebP structural defects are named rejections, not silent passes', () => {
    const chunk = (id: string, data: Buffer): Buffer => {
      const h = Buffer.alloc(8);
      h.write(id);
      h.writeUInt32LE(data.length, 4);
      return Buffer.concat([h, data, ...(data.length % 2 ? [Buffer.alloc(1)] : [])]);
    };
    const webp = (...chunks: Buffer[]): Uint8Array => {
      const body = Buffer.concat([Buffer.from('WEBP'), ...chunks]);
      const h = Buffer.alloc(8);
      h.write('RIFF');
      h.writeUInt32LE(body.length, 4);
      return new Uint8Array(Buffer.concat([h, body]));
    };
    const vp8 = (keyFrame = true): Buffer => {
      const d = Buffer.alloc(10);
      d[0] = keyFrame ? 0x10 : 0x11; // frame tag: show_frame | frame type
      d.set([0x9d, 0x01, 0x2a], 3);
      d.writeUInt16LE(16, 6);
      d.writeUInt16LE(8, 8);
      return chunk('VP8 ', d);
    };
    const vp8l = (version = 0): Buffer => {
      const d = Buffer.alloc(5);
      d[0] = 0x2f;
      d.writeUInt32LE((15 | (7 << 14) | (1 << 28) | (version << 29)) >>> 0, 1);
      return chunk('VP8L', d);
    };
    const vp8x = (flags = 0): Buffer => {
      const d = Buffer.alloc(10);
      d[0] = flags;
      d.set([15, 0, 0, 7, 0, 0], 4); // 16x8 canvas
      return chunk('VP8X', d);
    };
    // Legal simple lossy / lossless (odd-sized VP8L chunk + pad) and
    // extended still / animated forms.
    expect(validateAsset('webp', webp(vp8())).metadata).toMatchObject({ width: 16, height: 8, codec: 'VP8' });
    expect(validateAsset('webp', webp(vp8l())).metadata).toMatchObject({ width: 16, height: 8, codec: 'VP8L', hasAlpha: true });
    expect(validateAsset('webp', webp(vp8x(0x10), chunk('ALPH', Buffer.alloc(4)), vp8())).ok).toBe(true);
    const anim = webp(vp8x(0x02), chunk('ANIM', Buffer.alloc(6)), chunk('ANMF', Buffer.alloc(16)));
    expect(validateAsset('webp', anim).metadata).toMatchObject({ animated: true });
    // A VP8X canvas with no image after it used to pass on dimensions
    // alone; ALPH without a bitstream is not an image either.
    expect(validateAsset('webp', webp(vp8x())).errors.join(' ')).toMatch(/no VP8\/VP8L image chunk/);
    expect(validateAsset('webp', webp(vp8x(0x10), chunk('ALPH', Buffer.alloc(4)))).ok).toBe(false);
    // Animation flag without ANIM/ANMF frame data.
    expect(validateAsset('webp', webp(vp8x(0x02), vp8())).errors.join(' ')).toMatch(/no ANIM\/ANMF/);
    // Header fields must live inside their own chunk: a VP8 chunk
    // declaring 3 bytes used to read its dimensions from the bytes
    // after the chunk and pass.
    const shortVp8 = Buffer.concat([Buffer.from('VP8 '), Buffer.from([3, 0, 0, 0]), Buffer.alloc(12)]);
    expect(validateAsset('webp', webp(shortVp8)).errors.join(' ')).toMatch(/VP8 chunk too small/);
    const shortVp8l = Buffer.concat([Buffer.from('VP8L'), Buffer.from([1, 0, 0, 0, 0x2f]), Buffer.alloc(9)]);
    expect(validateAsset('webp', webp(shortVp8l)).errors.join(' ')).toMatch(/VP8L chunk too small/);
    // Non-key first frame and non-zero VP8L version are undecodable.
    expect(validateAsset('webp', webp(vp8(false))).errors.join(' ')).toMatch(/not a key frame/);
    expect(validateAsset('webp', webp(vp8l(1))).errors.join(' ')).toMatch(/VP8L version 1/);
    // VP8X size must be exactly 10 and reserved flag bits must be 0.
    expect(validateAsset('webp', webp(chunk('VP8X', Buffer.alloc(11)), vp8())).errors.join(' ')).toMatch(/must be exactly 10/);
    expect(validateAsset('webp', webp(vp8x(0x40), vp8())).errors.join(' ')).toMatch(/reserved flag bits/);
    // Chunks are bounded by the RIFF size, not the file length: a
    // second chunk overrunning the RIFF, and a truncated trailing
    // chunk header inside the RIFF, are named rejections.
    const overrunHeader = Buffer.alloc(8);
    overrunHeader.write('EXIF');
    overrunHeader.writeUInt32LE(999999, 4);
    expect(validateAsset('webp', webp(vp8x(), vp8(), overrunHeader)).errors.join(' ')).toMatch(/EXIF chunk overruns RIFF/);
    expect(validateAsset('webp', webp(vp8(), Buffer.from('EXI'))).errors.join(' ')).toMatch(/truncated chunk header/);
  });

  it('MP4 structural defects are named rejections, not silent passes', () => {
    const box = (type: string, payload: Buffer = Buffer.alloc(0)): Buffer => {
      const h = Buffer.alloc(8);
      h.writeUInt32BE(8 + payload.length, 0);
      h.write(type, 4, 'latin1');
      return Buffer.concat([h, payload]);
    };
    const ftyp = box('ftyp', Buffer.from('isom\0\0\0\0isomiso2', 'latin1'));
    const moov = box('moov', Buffer.alloc(8));
    const mdat = box('mdat', Buffer.alloc(16, 1));
    const mp4 = (...boxes: Buffer[]): Uint8Array => new Uint8Array(Buffer.concat(boxes));
    // Legal fast-start (moov first) and moov-last layouts.
    expect(validateAsset('mp4', mp4(ftyp, moov, mdat)).metadata)
      .toMatchObject({ brand: 'isom', boxes: 3, fastStart: true });
    expect(validateAsset('mp4', mp4(ftyp, mdat, moov)).metadata)
      .toMatchObject({ boxes: 3, fastStart: false });
    // 64-bit largesize and size-0 (extends to EOF) mdat forms.
    const large = Buffer.alloc(16 + 4);
    large.writeUInt32BE(1, 0);
    large.write('mdat', 4, 'latin1');
    large.writeBigUInt64BE(20n, 8);
    expect(validateAsset('mp4', mp4(ftyp, moov, large)).ok).toBe(true);
    const toEof = Buffer.concat([Buffer.from([0, 0, 0, 0]), Buffer.from('mdat'), Buffer.alloc(4, 1)]);
    expect(validateAsset('mp4', mp4(ftyp, moov, toEof)).ok).toBe(true);
    // An ftyp alone (or with zero padding after it) used to pass.
    expect(validateAsset('mp4', mp4(ftyp)).errors.join(' ')).toMatch(/moov box missing/);
    expect(validateAsset('mp4', mp4(ftyp, Buffer.alloc(32))).errors.join(' ')).toMatch(/not printable/);
    // Metadata without media, and an empty mdat, carry no playable data.
    expect(validateAsset('mp4', mp4(ftyp, moov)).errors.join(' ')).toMatch(/no media data/);
    expect(validateAsset('mp4', mp4(ftyp, moov, box('mdat'))).errors.join(' ')).toMatch(/no media data/);
    // A box overrunning the file, a size smaller than its header, and a
    // truncated trailing header are named rejections.
    const overrun = Buffer.alloc(8);
    overrun.writeUInt32BE(999999, 0);
    overrun.write('free', 4, 'latin1');
    expect(validateAsset('mp4', mp4(ftyp, moov, mdat, overrun)).errors.join(' ')).toMatch(/free box .* overruns file/);
    const tiny = Buffer.alloc(8);
    tiny.writeUInt32BE(4, 0);
    tiny.write('free', 4, 'latin1');
    expect(validateAsset('mp4', mp4(ftyp, tiny, moov, mdat)).errors.join(' ')).toMatch(/smaller than its header/);
    expect(validateAsset('mp4', mp4(ftyp, moov, mdat, Buffer.from('fre'))).errors.join(' '))
      .toMatch(/truncated box header/);
    // ftyp must hold whole brands: 18 bytes cuts a compatible brand short.
    const cutBrand = box('ftyp', Buffer.from('isom\0\0\0\0is', 'latin1'));
    expect(validateAsset('mp4', mp4(cutBrand, moov, mdat)).errors.join(' ')).toMatch(/whole brands/);
  });

  it('MP3 frame walk: consecutive frames, truncation and tags are checked', () => {
    // MPEG-1 Layer III, 128 kbps, 44.1 kHz: frame length 417 bytes.
    const frame = Buffer.alloc(417);
    frame.set([0xff, 0xfb, 0x90, 0x00], 0);
    const mp3 = (...parts: Buffer[]): Uint8Array => new Uint8Array(Buffer.concat(parts));
    expect(validateAsset('mp3', mp3(frame, frame, frame)).metadata)
      .toMatchObject({ frames: 3, sampleRate: 44100, channels: 2, bitrateKbps: 128, hasId3: false });
    // ID3v2 header (synchsafe size 20) and an ID3v1 trailer are legal.
    const id3 = Buffer.alloc(30);
    id3.write('ID3', 0, 'latin1');
    id3[9] = 20;
    const tag = Buffer.alloc(128);
    tag.write('TAG', 0, 'latin1');
    expect(validateAsset('mp3', mp3(id3, frame, frame, tag)).metadata)
      .toMatchObject({ frames: 2, hasId3: true });
    // A truncated final frame and junk between frames are named rejections.
    expect(validateAsset('mp3', mp3(frame, frame.subarray(0, 200))).errors.join(' '))
      .toMatch(/overruns file \(truncated\)/);
    expect(validateAsset('mp3', mp3(frame, Buffer.alloc(16, 1), frame)).errors.join(' '))
      .toMatch(/frame header invalid at offset 417/);
    // A lone sync in junk (no consecutive frame) does not validate.
    const junk = Buffer.alloc(512, 1);
    junk.set([0xff, 0xfb, 0x90, 0x00], 100);
    expect(validateAsset('mp3', new Uint8Array(junk)).errors.join(' '))
      .toMatch(/frame sync not found/);
    // Non-synchsafe ID3 size is rejected.
    const badId3 = Buffer.from(id3);
    badId3[9] = 0x80;
    expect(validateAsset('mp3', mp3(badId3, frame, frame)).errors.join(' '))
      .toMatch(/not synchsafe/);
  });

  it('WebM EBML walk: DocType, segment structure and media are checked', () => {
    expect(validateAsset('webm', buildWebm()).metadata)
      .toMatchObject({ container: 'webm', clusters: 1 });
    // Matroska DocType is a named rejection, not a browser-playable pass.
    expect(validateAsset('webm', buildWebm('matroska')).errors.join(' '))
      .toMatch(/DocType is "matroska"/);
    // Header alone (no Segment) and a truncated segment are rejected;
    // both used to pass on magic + "webm" string + a stray Segment ID.
    const headerOnly = buildWebm().subarray(0, 16);
    expect(validateAsset('webm', headerOnly).errors.join(' '))
      .toMatch(/Segment element missing/);
    const truncated = buildWebm().subarray(0, buildWebm().length - 5);
    expect(validateAsset('webm', truncated).errors.join(' '))
      .toMatch(/overruns file \(truncated\)/);
    // Segment without Tracks, and Tracks without any Cluster media.
    const header = Buffer.from(buildWebm().subarray(0, 16));
    const noTracks = new Uint8Array(Buffer.concat([header,
      ebmlElement([0x18, 0x53, 0x80, 0x67],
        ebmlElement([0x1f, 0x43, 0xb6, 0x75], ebmlElement([0xa3], Buffer.alloc(4, 1))))]));
    expect(validateAsset('webm', noTracks).errors.join(' ')).toMatch(/Tracks element missing/);
    const noCluster = new Uint8Array(Buffer.concat([header,
      ebmlElement([0x18, 0x53, 0x80, 0x67],
        ebmlElement([0x16, 0x54, 0xae, 0x6b], ebmlElement([0xae], Buffer.alloc(8))))]));
    expect(validateAsset('webm', noCluster).errors.join(' ')).toMatch(/no Cluster media data/);
  });

  it('OGG page walk: CRC, sequence, bounds and end-of-stream are checked', () => {
    // Build real Ogg pages (non-reflected CRC, poly 0x04c11db7).
    const table = new Uint32Array(256);
    for (let i = 0; i < 256; i++) {
      let r = i << 24;
      for (let k = 0; k < 8; k++) r = (r & 0x80000000) !== 0 ? (r << 1) ^ 0x04c11db7 : r << 1;
      table[i] = r >>> 0;
    }
    const page = (headerType: number, sequence: number, payload: Buffer, serial = 7): Buffer => {
      const segments: number[] = [];
      let rest = payload.length;
      while (rest >= 255) { segments.push(255); rest -= 255; }
      segments.push(rest);
      const out = Buffer.alloc(27 + segments.length + payload.length);
      out.write('OggS', 0, 'latin1');
      out[5] = headerType;
      out.writeUInt32LE(serial, 14);
      out.writeUInt32LE(sequence, 18);
      out[26] = segments.length;
      segments.forEach((s, i) => { out[27 + i] = s; });
      payload.copy(out, 27 + segments.length);
      let crc = 0;
      for (const b of out) crc = ((crc << 8) ^ table[((crc >>> 24) ^ b) & 0xff]!) >>> 0;
      out.writeUInt32LE(crc, 22);
      return out;
    };
    const ogg = (...pages: Buffer[]): Uint8Array => new Uint8Array(Buffer.concat(pages));
    const head = page(0x02, 0, Buffer.from('OpusHead\x01\x01', 'latin1'));
    const body = page(0x00, 1, Buffer.alloc(300, 3));
    const tail = page(0x04, 2, Buffer.alloc(10, 4));
    expect(validateAsset('ogg', ogg(head, body, tail)).metadata)
      .toMatchObject({ codec: 'opus', pages: 3, streams: 1 });
    // A lone BOS page (truncated download) used to pass on the
    // capture pattern alone.
    expect(validateAsset('ogg', ogg(head)).errors.join(' ')).toMatch(/end-of-stream/);
    expect(validateAsset('ogg', ogg(head, body)).errors.join(' ')).toMatch(/end-of-stream/);
    // Corrupted payload byte: page CRC names the defect.
    const corrupt = Buffer.from(body);
    corrupt[corrupt.length - 1] ^= 0xff;
    expect(validateAsset('ogg', ogg(head, corrupt, tail)).errors.join(' ')).toMatch(/CRC mismatch/);
    // Missing page: sequence gap is a named rejection.
    expect(validateAsset('ogg', ogg(head, tail)).errors.join(' ')).toMatch(/sequence 2, expected 1/);
    // Trailing garbage and a truncated final page are not silent passes.
    expect(validateAsset('ogg', ogg(head, body, tail, Buffer.from('junk'))).errors.join(' '))
      .toMatch(/truncated page header/);
    const cut = ogg(head, body, tail).subarray(0, head.length + body.length + 30);
    expect(validateAsset('ogg', cut).errors.join(' ')).toMatch(/overruns file/);
    // First page without BOS is not a stream start.
    expect(validateAsset('ogg', ogg(page(0x04, 0, Buffer.from('OpusHead', 'latin1')))).errors.join(' '))
      .toMatch(/beginning-of-stream/);
  });

  it('STL binary: size mismatch rejected', () => {
    expect(validateAsset('stl', buildStlBinary()).ok).toBe(true);
    const bad = buildStlBinary().subarray(0, 100);
    const r = validateAsset('stl', bad);
    expect(r.ok).toBe(false);
  });

  it('STL ASCII validation agrees with the importer; binary solid header stays binary', () => {
    const enc = (s: string) => new TextEncoder().encode(s);
    const facet = (verts: string) => ` facet normal 0 0 1\n  outer loop\n${verts}  endloop\n endfacet\n`;
    const tri = facet('   vertex 0 0 0\n   vertex 1 0 0\n   vertex 0 1 0\n');
    const ok = validateAsset('stl', enc(`solid tri\n${tri}endsolid tri\n`));
    expect(ok.ok).toBe(true);
    expect(ok.metadata['triangles']).toBe(1);
    expect(ok.metadata['vertices']).toBe(3);
    expect(ok.metadata['bounds']).toEqual({ min: [0, 0, 0], max: [1, 1, 0] });
    // NaN / missing vertex coordinates passed validation before and
    // only failed inside parseStl.
    const nan = validateAsset('stl', enc(`solid x\n${facet('   vertex 0 0 NaN\n   vertex 1 0 0\n   vertex 0 1 0\n')}endsolid x\n`));
    expect(nan.ok).toBe(false);
    expect(nan.errors.join(' ')).toMatch(/vertex at line 4 has invalid coordinates/);
    expect(validateAsset('stl', enc(`solid x\n${facet('   vertex 0 0\n   vertex 1 0 0\n   vertex 0 1 0\n')}endsolid x\n`)).ok).toBe(false);
    // Truncated facet (2 vertices) and facet/vertex count mismatch:
    // the importer rejects incomplete facets / silently regroups.
    const truncated = validateAsset('stl', enc(`solid x\n${facet('   vertex 0 0 0\n   vertex 1 0 0\n')}endsolid x\n`));
    expect(truncated.ok).toBe(false);
    expect(truncated.errors.join(' ')).toMatch(/1 facets but 2 vertices/);
    expect(validateAsset('stl', enc(`solid x\n${tri}${facet('')}endsolid x\n`)).ok).toBe(false);
    // Classic ambiguity: binary STL whose header starts with "solid"
    // and contains "facet" must validate as binary (parseStl does).
    const binary = buildStlBinary();
    binary.set(enc('solid facet normal trick'), 0);
    const asBinary = validateAsset('stl', binary);
    expect(asBinary.ok).toBe(true);
    expect(asBinary.metadata['ascii']).toBeUndefined();
    expect(asBinary.metadata['triangles']).toBe(1);
  });

  it('garbage rejected as unknown format', () => {
    const r = validateAsset('unknown', new Uint8Array([1, 2, 3, 4]));
    expect(r.ok).toBe(false);
  });
});

describe('M2 import pipeline', () => {
  let pipeline: AssetPipeline;
  beforeEach(async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aether-m2-'));
    pipeline = new AssetPipeline(dir);
  });

  it('import registers asset; stored hash equals original bytes hash', async () => {
    const glb = buildGlb();
    const expectedHash = createHash('sha256').update(glb).digest('hex');
    const r = await pipeline.importAsset(glb, 'tri.glb');
    expect(r.ok).toBe(true);
    expect(r.asset!.contentHash).toBe(expectedHash);
    expect(r.asset!.kind).toBe('model');
    expect(pipeline.list()).toHaveLength(1);
  });

  it('duplicate import returns existing asset flagged duplicate', async () => {
    const png = buildPng();
    const first = await pipeline.importAsset(png, 'a.png');
    const second = await pipeline.importAsset(png, 'b.png');
    expect(second.asset!.assetId).toBe(first.asset!.assetId);
    expect(second.asset!.duplicate).toBe(true);
    expect(pipeline.list()).toHaveLength(1);
  });

  it('missing dependency reported, not hidden', async () => {
    const r = await pipeline.importAsset(new TextEncoder().encode(OBJ_TEXT), 'cube.obj', { availableFiles: [] });
    expect(r.ok).toBe(true);
    expect(r.asset!.missingDependencies).toEqual(['cube.mtl']);
    const r2 = await pipeline.importAsset(new TextEncoder().encode(OBJ_TEXT.replace('cube.mtl', 'other.mtl')), 'cube2.obj', { availableFiles: ['other.mtl'] });
    expect(r2.asset!.missingDependencies).toEqual([]);
  });

  it('bad file rejected with reasons and not registered', async () => {
    const r = await pipeline.importAsset(new Uint8Array([0, 1, 2, 3]), 'junk.bin');
    expect(r.ok).toBe(false);
    expect(r.validation.errors.length).toBeGreaterThan(0);
    expect(pipeline.list()).toHaveLength(0);
  });

  it('batch import: mixed valid/invalid, siblings resolve dependencies', async () => {
    const results = await pipeline.importMany([
      { bytes: buildGlb(), name: 'tri.glb' },
      { bytes: new TextEncoder().encode(OBJ_TEXT), name: 'cube.obj' },
      { bytes: new TextEncoder().encode('mtl content'), name: 'cube.mtl' },
      { bytes: new Uint8Array([9, 9, 9]), name: 'bad.xyz' },
    ]);
    expect(results.filter((r) => r.result.ok)).toHaveLength(2); // glb + obj (mtl not a native format)
    const obj = results.find((r) => r.name === 'cube.obj')!;
    expect(obj.result.asset!.missingDependencies).toEqual([]); // cube.mtl present in batch
    const bad = results.find((r) => r.name === 'bad.xyz')!;
    expect(bad.result.ok).toBe(false);
  });

  it('index rebuild after restart recovers assets', async () => {
    await pipeline.importAsset(buildPng(), 'tex.png');
    const dir = (pipeline as unknown as { sceneDir: string }).sceneDir;
    const fresh = new AssetPipeline(dir);
    await fresh.rebuildIndex();
    expect(fresh.list()).toHaveLength(1);
    expect(fresh.list()[0]!.format).toBe('png');
  });
});

describe('M2 thumbnails', () => {
  it('WAV waveform SVG generated from samples', () => {
    const thumb = waveformThumbnail(buildWav(0.25));
    expect(thumb.mime).toBe('image/svg+xml');
    expect(new TextDecoder().decode(thumb.data)).toContain('<rect');
  });

  it('model bounds preview SVG contains real stats', async () => {
    const glb = buildGlb();
    const v = validateAsset('glb', glb);
    const thumb = await makeThumbnail('glb', glb, v.metadata, 'tri.glb');
    const svg = new TextDecoder().decode(thumb.data);
    expect(svg).toContain('3 verts');
    expect(svg).toContain('1.00 × 1.00 × 0.00');
  });

  it('PNG thumbnail is a real downscaled PNG via Chrome', async () => {
    const thumb = await makeThumbnail('png', buildPng(64, 64), {}, 'big.png');
    expect(thumb.mime).toBe('image/png');
    expect(thumb.data[0]).toBe(0x89);
    expect(thumb.data.length).toBeGreaterThan(100);
  }, 60000);
});

describe('M2 hot reload watcher', () => {
  it('new file in watched dir gets imported; bad file rejected with event', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'aether-watch-'));
    const pipeline = new AssetPipeline(dir);
    const events: string[] = [];
    const watcher = new AssetWatcher(dir, pipeline, (e) => events.push(`${e.type}:${e.name}`));
    watcher.start();
    try {
      await writeFile(join(dir, 'tex.png'), buildPng());
      await writeFile(join(dir, 'junk.png'), new Uint8Array([1, 2, 3]));
      await new Promise((r) => setTimeout(r, 1500));
      expect(events).toContain('imported:tex.png');
      expect(events).toContain('rejected:junk.png');
      expect(pipeline.list()).toHaveLength(1);
    } finally {
      watcher.stop();
    }
  }, 30000);
});
