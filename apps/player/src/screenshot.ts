// F9 Player screenshot export: PNG capture validation, timestamped
// filenames with conflict handling, controlled browser download.
// Pure helpers are unit-tested; the download itself goes through a
// temporary anchor (no arbitrary filesystem access).

const PNG_SIGNATURE = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a];

export function isValidPng(bytes: Uint8Array): boolean {
  if (bytes.length < 24) return false;
  for (let i = 0; i < PNG_SIGNATURE.length; i++) {
    if (bytes[i] !== PNG_SIGNATURE[i]) return false;
  }
  // IHDR chunk type at offset 12.
  return bytes[12] === 0x49 && bytes[13] === 0x48 && bytes[14] === 0x44 && bytes[15] === 0x52;
}

/** Parse PNG width/height from the IHDR chunk. Null when invalid. */
export function pngDimensions(bytes: Uint8Array): { width: number; height: number } | null {
  if (!isValidPng(bytes)) return null;
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const width = view.getUint32(16);
  const height = view.getUint32(20);
  if (width === 0 || height === 0) return null;
  return { width, height };
}

/** Decode a base64 data URL to bytes. Throws on malformed input. */
export function dataUrlToBytes(dataUrl: string): Uint8Array {
  const comma = dataUrl.indexOf(',');
  if (!dataUrl.startsWith('data:') || comma < 0) throw new Error('不是有效的 data URL');
  const base64 = dataUrl.slice(comma + 1);
  const binary = atob(base64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return bytes;
}

function pad(n: number): string { return String(n).padStart(2, '0'); }

/**
 * Timestamped screenshot filename. `taken` holds names already used
 * this session; same-second captures get -2, -3, ... suffixes.
 */
export function screenshotFilename(sceneId: string, date: Date, taken: ReadonlySet<string>): string {
  const stamp = `${date.getFullYear()}${pad(date.getMonth() + 1)}${pad(date.getDate())}-${pad(date.getHours())}${pad(date.getMinutes())}${pad(date.getSeconds())}`;
  const base = `aether-${sceneId}-${stamp}`;
  let name = `${base}.png`;
  let n = 2;
  while (taken.has(name)) {
    name = `${base}-${n}.png`;
    n++;
  }
  return name;
}

export interface ScreenshotResult {
  ok: boolean;
  filename?: string;
  width?: number;
  height?: number;
  error?: string;
}

/**
 * Capture -> validate -> download. `capture` returns a PNG data URL
 * (ThreeBackend.screenshot); `download` performs the browser save.
 * Failures are reported, never thrown past this boundary.
 */
export function captureScreenshot(
  capture: () => string,
  sceneId: string,
  taken: Set<string>,
  download: (bytes: Uint8Array, filename: string) => void,
  now: () => Date = () => new Date(),
): ScreenshotResult {
  try {
    const dataUrl = capture();
    if (!dataUrl) return { ok: false, error: '渲染器尚未就绪，无法截图' };
    const bytes = dataUrlToBytes(dataUrl);
    const dims = pngDimensions(bytes);
    if (!dims) return { ok: false, error: '截图数据不是有效的 PNG' };
    const filename = screenshotFilename(sceneId, now(), taken);
    download(bytes, filename);
    taken.add(filename);
    return { ok: true, filename, width: dims.width, height: dims.height };
  } catch (err) {
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  }
}

/** Browser download via Blob URL + temporary anchor. */
export function downloadBytes(bytes: Uint8Array, filename: string): void {
  const blob = new Blob([bytes.buffer as ArrayBuffer], { type: 'image/png' });
  const url = URL.createObjectURL(blob);
  try {
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
  } finally {
    window.setTimeout(() => URL.revokeObjectURL(url), 1000);
  }
}
