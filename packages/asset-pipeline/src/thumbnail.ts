// Thumbnails (M2). Images: real downscale via headless Chrome canvas.
// Audio WAV: waveform SVG from actual samples. Models: honest bounds/stats
// preview card in M2; true 3D render thumbnails arrive with the M31 renderer.
import { execFile } from 'node:child_process';
import { mkdtemp, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export interface Thumbnail {
  mime: 'image/png' | 'image/svg+xml';
  data: Uint8Array;
  kind: 'image-downscale' | 'waveform' | 'bounds-preview';
}

const CHROME_CANDIDATES = [
  process.env['AETHER_CHROME'] ?? '',
  '/home/hatch/workspace/voxel-jam-2026/chrome-linux64/chrome',
  'chromium',
  'google-chrome',
].filter(Boolean);

function runChrome(htmlPath: string, outPath: string, timeoutMs = 30000): Promise<void> {
  return new Promise((resolve, reject) => {
    const tryNext = (i: number) => {
      if (i >= CHROME_CANDIDATES.length) { reject(new Error('no Chrome binary available for thumbnails')); return; }
      execFile(
        CHROME_CANDIDATES[i]!,
        ['--headless', '--no-sandbox', '--enable-unsafe-swiftshader', '--use-angle=swiftshader',
          '--window-size=256,256', '--virtual-time-budget=8000', `--screenshot=${outPath}`, `file://${htmlPath}`],
        { timeout: timeoutMs },
        (err) => {
          if (err && i + 1 < CHROME_CANDIDATES.length) tryNext(i + 1);
          else if (err) reject(err);
          else resolve();
        },
      );
    };
    tryNext(0);
  });
}

export async function imageThumbnail(bytes: Uint8Array, mime: string): Promise<Thumbnail> {
  const dir = await mkdtemp(join(tmpdir(), 'aether-thumb-'));
  try {
    const dataUrl = `data:${mime};base64,${Buffer.from(bytes).toString('base64')}`;
    const html = `<!doctype html><body style="margin:0;background:#111;display:flex;align-items:center;justify-content:center;height:100vh">
<img src="${dataUrl}" style="max-width:256px;max-height:256px;object-fit:contain"></body>`;
    const htmlPath = join(dir, 'thumb.html');
    const outPath = join(dir, 'thumb.png');
    await writeFile(htmlPath, html);
    await runChrome(htmlPath, outPath);
    const data = new Uint8Array(await readFile(outPath));
    return { mime: 'image/png', data, kind: 'image-downscale' };
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => undefined);
  }
}

export function waveformThumbnail(wavBytes: Uint8Array): Thumbnail {
  const dv = new DataView(wavBytes.buffer, wavBytes.byteOffset, wavBytes.byteLength);
  // Locate data chunk
  let offset = 12;
  let dataStart = -1;
  let dataLen = 0;
  let bits = 16;
  let channels = 1;
  while (offset + 8 <= wavBytes.length) {
    const id = new TextDecoder().decode(wavBytes.subarray(offset, offset + 4));
    const size = dv.getUint32(offset + 4, true);
    if (id === 'fmt ') {
      channels = dv.getUint16(offset + 10, true);
      bits = dv.getUint16(offset + 22, true);
    } else if (id === 'data') {
      dataStart = offset + 8;
      dataLen = Math.min(size, wavBytes.length - dataStart);
    }
    offset += 8 + size + (size % 2);
  }
  const bars = 64;
  const peaks: number[] = [];
  if (dataStart >= 0 && bits === 16) {
    const totalSamples = Math.floor(dataLen / 2 / Math.max(1, channels));
    const perBar = Math.max(1, Math.floor(totalSamples / bars));
    for (let b = 0; b < bars; b++) {
      let peak = 0;
      for (let s = 0; s < perBar; s++) {
        const idx = dataStart + (b * perBar + s) * channels * 2;
        if (idx + 2 > wavBytes.length) break;
        peak = Math.max(peak, Math.abs(dv.getInt16(idx, true)) / 32768);
      }
      peaks.push(peak);
    }
  }
  const rects = peaks.map((p, i) => {
    const h = Math.max(2, Math.round(p * 110));
    return `<rect x="${i * 4}" y="${64 - h / 2}" width="3" height="${h}" fill="#e8e8e8"/>`;
  }).join('');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="128" viewBox="0 0 256 128"><rect width="256" height="128" fill="#141414"/>${rects}</svg>`;
  return { mime: 'image/svg+xml', data: new TextEncoder().encode(svg), kind: 'waveform' };
}

export function boundsPreviewThumbnail(metadata: Record<string, unknown>, name: string): Thumbnail {
  const bounds = metadata['bounds'] as { min: number[]; max: number[] } | undefined;
  const tris = metadata['triangles'] ?? metadata['faces'] ?? 0;
  const verts = metadata['vertices'] ?? 0;
  let box = '';
  if (bounds) {
    const size = [0, 1, 2].map((a) => (bounds.max[a]! - bounds.min[a]!).toFixed(2)).join(' × ');
    box = `<rect x="78" y="30" width="100" height="70" fill="none" stroke="#e8e8e8" stroke-width="1.5"/>
<path d="M78 30 L98 14 L198 14 L178 30 M198 14 L198 84 L178 100 M178 100 L98 100 L98 14" fill="none" stroke="#8a8a8a" stroke-width="1"/>
<text x="128" y="118" fill="#a3a3a3" font-size="10" text-anchor="middle" font-family="monospace">${size} m</text>`;
  }
  const safeName = name.replace(/[<>&"]/g, '');
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="256" height="128" viewBox="0 0 256 128"><rect width="256" height="128" fill="#141414"/>${box}
<text x="128" y="24" fill="#ececec" font-size="11" text-anchor="middle" font-family="monospace">${safeName}</text>
<text x="128" y="126" fill="#6b6b6b" font-size="9" text-anchor="middle" font-family="monospace">bounds preview · ${verts} verts · ${tris} tris</text></svg>`;
  return { mime: 'image/svg+xml', data: new TextEncoder().encode(svg), kind: 'bounds-preview' };
}

export async function makeThumbnail(
  format: string,
  bytes: Uint8Array,
  metadata: Record<string, unknown>,
  name: string,
): Promise<Thumbnail> {
  if (format === 'png') return imageThumbnail(bytes, 'image/png');
  if (format === 'jpeg') return imageThumbnail(bytes, 'image/jpeg');
  if (format === 'wav') return waveformThumbnail(bytes);
  return boundsPreviewThumbnail(metadata, name);
}
