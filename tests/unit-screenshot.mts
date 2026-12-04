// F9 screenshot helper unit checks: PNG validation, IHDR parsing,
// filename conflicts, capture failure paths.
// Run: npx tsx tests/unit-screenshot.mts
import {
  captureScreenshot, dataUrlToBytes, isValidPng, pngDimensions, screenshotFilename,
} from '../apps/player/src/screenshot.js';

let failures = 0;
function check(name: string, cond: boolean, detail = ''): void {
  if (cond) console.log(`  ok: ${name}`);
  else { failures++; console.error(`  FAIL: ${name} ${detail}`); }
}

// Minimal valid PNG header: signature + IHDR (width 4, height 2).
function fakePng(width: number, height: number): Uint8Array {
  const bytes = new Uint8Array(33);
  bytes.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
  const view = new DataView(bytes.buffer);
  view.setUint32(8, 13); // IHDR length
  bytes.set([0x49, 0x48, 0x44, 0x52], 12); // 'IHDR'
  view.setUint32(16, width);
  view.setUint32(20, height);
  return bytes;
}

const png = fakePng(1920, 1080);
check('valid PNG signature accepted', isValidPng(png));
check('IHDR dimensions parsed', pngDimensions(png)?.width === 1920 && pngDimensions(png)?.height === 1080);
check('truncated bytes rejected', !isValidPng(png.slice(0, 10)) && pngDimensions(png.slice(0, 10)) === null);
check('non-PNG rejected', !isValidPng(new TextEncoder().encode('not a png at all, really not')));

const dataUrl = `data:image/png;base64,${Buffer.from(png).toString('base64')}`;
check('data URL decodes to same bytes', Buffer.from(dataUrlToBytes(dataUrl)).equals(Buffer.from(png)));
let threw = false;
try { dataUrlToBytes('http://example.com/x.png'); } catch { threw = true; }
check('malformed data URL throws', threw);

const date = new Date(2026, 11, 4, 21, 5, 9);
const taken = new Set<string>();
const n1 = screenshotFilename('scene1', date, taken);
check('timestamped filename', n1 === 'aether-scene1-20261204-210509.png', n1);
taken.add(n1);
const n2 = screenshotFilename('scene1', date, taken);
check('same-second conflict gets -2 suffix', n2 === 'aether-scene1-20261204-210509-2.png', n2);
taken.add(n2);
check('third conflict gets -3', screenshotFilename('scene1', date, taken) === 'aether-scene1-20261204-210509-3.png');

const downloads: { filename: string; size: number }[] = [];
const okResult = captureScreenshot(() => dataUrl, 'scene1', new Set(), (bytes, filename) => downloads.push({ filename, size: bytes.length }), () => date);
check('capture success reports filename + dimensions', okResult.ok && okResult.width === 1920 && okResult.filename === n1);
check('download received PNG bytes', downloads.length === 1 && downloads[0]!.size === png.length);

const emptyResult = captureScreenshot(() => '', 'scene1', new Set(), () => { throw new Error('must not download'); });
check('empty capture fails with message, no download', !emptyResult.ok && (emptyResult.error ?? '').includes('尚未就绪'));
const badResult = captureScreenshot(() => 'data:image/png;base64,aGVsbG8=', 'scene1', new Set(), () => { throw new Error('must not download'); });
check('invalid PNG fails with message', !badResult.ok && (badResult.error ?? '').includes('PNG'));
const throwResult = captureScreenshot(() => { throw new Error('gl context lost'); }, 'scene1', new Set(), () => {});
check('capture exception surfaces as failure', !throwResult.ok && (throwResult.error ?? '').includes('gl context lost'));

if (failures > 0) { console.error(`\n${failures} FAILURES`); process.exit(1); }
console.log('\nUNIT SCREENSHOT PASS');
