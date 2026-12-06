#!/usr/bin/env python3
"""Generate VN sample voice files with espeak-ng (local TTS, no credentials).

Honest scope: espeak-ng voices are intelligible but robotic — these are
sample/demo voices proving the playback pipeline end to end, not studio
acting. The VN report marks voice quality accordingly.

Per-character voices: linxi -> female variant, chenyu -> male variant.
Output: samples/vn-letters-of-the-tide/voice/<scene>-<i>-<locale>.ogg
(opus, 24 kHz mono). Re-runnable; skips existing files unless --force.
"""
import json, os, subprocess, sys, tempfile

ROOT = os.path.join(os.path.dirname(__file__), '..', 'samples', 'vn-letters-of-the-tide')
VOICES = {
    ('linxi', 'zh-CN'): ('cmn+f3', '165', '62'),
    ('chenyu', 'zh-CN'): ('cmn+m3', '160', '42'),
    ('linxi', 'en'): ('en+f3', '155', '62'),
    ('chenyu', 'en'): ('en+m3', '150', '42'),
}

def gen(text: str, voice: str, speed: str, pitch: str, dst: str) -> None:
    with tempfile.NamedTemporaryFile(suffix='.wav', delete=False) as tf:
        wav = tf.name
    try:
        subprocess.run(['espeak-ng', '-v', voice, '-s', speed, '-p', pitch, '-w', wav, text],
                       check=True, capture_output=True, timeout=60)
        subprocess.run(['ffmpeg', '-y', '-loglevel', 'error', '-i', wav,
                        '-ac', '1', '-ar', '24000', '-c:a', 'libopus', '-b:a', '32k', dst],
                       check=True, capture_output=True, timeout=60)
    finally:
        if os.path.exists(wav):
            os.remove(wav)

def main() -> None:
    force = '--force' in sys.argv
    story = json.load(open(os.path.join(ROOT, 'story.json')))
    locales = {
        'zh-CN': json.load(open(os.path.join(ROOT, 'locales', 'zh-CN.json')))['entries'],
        'en': json.load(open(os.path.join(ROOT, 'locales', 'en.json')))['entries'],
    }
    os.makedirs(os.path.join(ROOT, 'voice'), exist_ok=True)
    made = skipped = 0
    for sc in story['scenes']:
        for i, line in enumerate(sc['lines']):
            sp = line.get('speaker')
            if not sp or 'voice' not in line:
                continue
            for locale, ref in line['voice'].items():
                dst = os.path.join(ROOT, ref)
                if os.path.exists(dst) and not force:
                    skipped += 1
                    continue
                text = locales[locale][line['textKey']]
                # strip stage-direction parentheses for TTS
                text = text.replace('（', ' ').replace('）', ' ').replace('(', ' ').replace(')', ' ')
                voice, speed, pitch = VOICES[(sp, locale)]
                gen(text, voice, speed, pitch, dst)
                made += 1
    total = sum(os.path.getsize(os.path.join(ROOT, 'voice', f)) for f in os.listdir(os.path.join(ROOT, 'voice')))
    print(f'voice: made={made} skipped={skipped} total_bytes={total}')

if __name__ == '__main__':
    main()
