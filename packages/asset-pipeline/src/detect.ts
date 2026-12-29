// Format detection by magic bytes (extension only as tiebreaker).
export type AssetFormat = 'glb' | 'gltf' | 'obj' | 'stl' | 'png' | 'jpeg' | 'webp' | 'wav' | 'mp3' | 'ogg' | 'webm' | 'mp4' | 'json' | 'text' | 'unknown';
export type AssetKind = 'model' | 'image' | 'audio' | 'video' | 'data' | 'unknown';

export function detectFormat(bytes: Uint8Array, name: string): AssetFormat {
  const ext = name.toLowerCase().split('.').pop() ?? '';
  const head = bytes.subarray(0, 16);
  const text = new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(0, 256));
  // GLB magic 'glTF'
  if (head[0] === 0x67 && head[1] === 0x6c && head[2] === 0x54 && head[3] === 0x46) return 'glb';
  // PNG
  if (head[0] === 0x89 && head[1] === 0x50 && head[2] === 0x4e && head[3] === 0x47) return 'png';
  // JPEG
  if (head[0] === 0xff && head[1] === 0xd8 && head[2] === 0xff) return 'jpeg';
  // WAV RIFF
  if (text.startsWith('RIFF') && text.slice(8, 12) === 'WAVE') return 'wav';
  // WebP RIFF
  if (text.startsWith('RIFF') && text.slice(8, 12) === 'WEBP') return 'webp';
  // OGG
  if (text.startsWith('OggS')) return 'ogg';
  // WebM: EBML header (1A 45 DF A3) with DocType "webm" in the header area.
  // Matroska shares the EBML magic; its DocType is "matroska" and stays
  // unrecognized here (browsers do not play it natively).
  if (head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) {
    const headerText = new TextDecoder('utf-8', { fatal: false }).decode(bytes.subarray(0, 512));
    if (headerText.includes('webm')) return 'webm';
    return 'unknown';
  }
  // MP4/MOV: 'ftyp' box at offset 4.
  if (text.slice(4, 8) === 'ftyp') return 'mp4';
  // MP3: ID3 or frame sync
  if (text.startsWith('ID3') || (head[0] === 0xff && (head[1]! & 0xe0) === 0xe0)) return 'mp3';
  // STL binary: size = 84 + 50 * triangleCount
  if (bytes.length >= 84) {
    const dv = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const triCount = dv.getUint32(80, true);
    if (84 + triCount * 50 === bytes.length && triCount > 0) return 'stl';
  }
  if (text.trimStart().startsWith('solid') && text.includes('facet')) return 'stl';
  // glTF JSON
  if (ext === 'gltf' || (text.trimStart().startsWith('{') && text.includes('"asset"'))) return 'gltf';
  if (ext === 'obj' || /^v\s/m.test(text) || text.includes('\nvn ') || text.startsWith('#')) {
    if (ext === 'obj' || /^v\s+-?[\d.]/m.test(text)) return 'obj';
  }
  if (ext === 'stl') return 'stl';
  if (ext === 'glb') return 'glb';
  // Data assets (tool reports etc.): JSON by extension or parseable sniff,
  // plain text by extension with a UTF-8 sanity check.
  if (ext === 'json') return 'json';
  const trimmed = text.trimStart();
  if (trimmed.startsWith('{') || trimmed.startsWith('[')) {
    try { JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)); return 'json'; } catch { /* not JSON */ }
  }
  if (['txt', 'md', 'csv', 'log'].includes(ext)) return 'text';
  return 'unknown';
}

export function kindOf(format: AssetFormat): AssetKind {
  switch (format) {
    case 'glb': case 'gltf': case 'obj': case 'stl': return 'model';
    case 'png': case 'jpeg': case 'webp': return 'image';
    case 'wav': case 'mp3': case 'ogg': return 'audio';
    case 'webm': case 'mp4': return 'video';
    case 'json': case 'text': return 'data';
    default: return 'unknown';
  }
}

/** Capability tiers for formats needing conversion (honest labeling, M38-style). */
export const FORMAT_SUPPORT: Record<string, { level: 'native' | 'convert' | 'unsupported'; note: string }> = {
  glb: { level: 'native', note: 'GLB binary glTF (full chunk-walk structural validation; parsed + validated natively)' },
  gltf: { level: 'native', note: 'glTF JSON + external buffers/images' },
  obj: { level: 'native', note: 'Wavefront OBJ (+MTL dependency tracking)' },
  stl: { level: 'native', note: 'STL binary/ASCII' },
  png: { level: 'native', note: 'PNG' },
  jpeg: { level: 'native', note: 'JPEG' },
  webp: { level: 'native', note: 'WebP (RIFF chunk-walk + VP8/VP8L/VP8X structural validation; decode by runtime/browser)' },
  wav: { level: 'native', note: 'WAV PCM' },
  mp3: { level: 'native', note: 'MP3 (header validation; decode by runtime)' },
  ogg: { level: 'native', note: 'OGG container (header validation)' },
  webm: { level: 'native', note: 'WebM video (EBML + DocType header validation; decode by runtime/browser)' },
  mp4: { level: 'native', note: 'MP4 video (top-level box-walk structural validation; decode by runtime/browser)' },
  json: { level: 'native', note: 'JSON data asset (parse validation; tool reports)' },
  text: { level: 'native', note: 'UTF-8 text data asset (tool reports/logs)' },
  fbx: { level: 'convert', note: 'FBX requires external converter (Blender path, A6 decision pending)' },
  usd: { level: 'convert', note: 'USD requires external converter' },
  blend: { level: 'convert', note: 'Blender native requires Blender (A6 decision pending)' },
};
