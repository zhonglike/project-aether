// Build a VN game package for a target platform through the governed
// build path (allocateOutputDir + license gate):
//   --platform web      self-contained static build; runs from a static
//                       server AND from file:// (classic-script bundle +
//                       inlined story data, no fetch of local JSON)
//   --platform windows  web payload + launcher (M8 windows-portable
//                       shape: .bat + README; real Windows run NOT
//                       VERIFIED — prepared on Linux)
//   --platform android  web payload + generated Kotlin WebView wrapper
//                       project (Gradle); APK build requires an Android
//                       SDK (NOT VERIFIED where no SDK is present)
// Run: ./node_modules/.bin/tsx tools/vn-export.mts [storyDir] [outRoot] [--platform web|windows|android] [--commercial]
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { execSync } from 'node:child_process';
import { allocateOutputDir } from '../packages/build-export/src/index.js';
import { validateStory, storyAssetRefs } from '../packages/visual-novel/src/index.js';
import { checkExport, unverifiedRecord } from '../packages/engine-core/src/index.js';

const argv = process.argv.slice(2);
const commercial = argv.includes('--commercial');
const platformArg = argv.find((a) => a.startsWith('--platform='))?.split('=')[1]
  ?? (argv.includes('--platform') ? argv[argv.indexOf('--platform') + 1] : 'web');
const platform = (platformArg ?? 'web') as 'web' | 'windows' | 'android';
if (!['web', 'windows', 'android'].includes(platform)) {
  console.error(`unknown platform "${platform}" (web|windows|android)`);
  process.exit(1);
}
const args = argv.filter((a) => !a.startsWith('--') && a !== platformArg);
const storyDir = args[0] ?? 'samples/vn-letters-of-the-tide';
const outRoot = args[1];

const storyRaw = JSON.parse(readFileSync(join(storyDir, 'story.json'), 'utf8')) as unknown;
const locales: Record<string, { entries: Record<string, string> }> = {};
for (const loc of ['zh-CN', 'en']) {
  const p = join(storyDir, 'locales', `${loc}.json`);
  if (existsSync(p)) locales[loc] = JSON.parse(readFileSync(p, 'utf8')) as { entries: Record<string, string> };
}
const present = new Set<string>();
const walk = (dir: string, rel: string) => {
  for (const name of readdirSync(dir)) {
    const full = join(dir, name);
    const r = rel ? `${rel}/${name}` : name;
    if (statSync(full).isDirectory()) walk(full, r);
    else present.add(r);
  }
};
walk(storyDir, '');

const validation = validateStory(storyRaw, {
  localeKeys: Object.fromEntries(Object.entries(locales).map(([l, t]) => [l, new Set(Object.keys(t.entries))])),
  knownAssets: present,
});
if (!validation.ok || !validation.story) {
  console.error('story validation failed:', JSON.stringify(validation.issues, null, 2));
  process.exit(1);
}
const story = validation.story;

const assetRefs = storyAssetRefs(story).filter((ref) => present.has(ref)).map((ref) => ({
  assetId: ref,
  name: ref,
  contentHash: createHash('sha256').update(readFileSync(join(storyDir, ref))).digest('hex'),
  license: unverifiedRecord('agent media generation / local TTS sample; terms unverified'),
}));
const gate = checkExport(assetRefs, { commercial });
if (!gate.ok) {
  console.error(`commercial export blocked: ${gate.blocked.map((b) => b.name).join(', ')}`);
  console.error('re-run without --commercial for the non-commercial sample path');
  process.exit(2);
}

// Build the file://-capable player bundle (classic script, no modules).
console.log('building export player bundle…');
execSync('pnpm --filter @aether/player exec vite build --config vite.export.config.ts', { stdio: 'inherit', timeout: 600000 });
const bundlePath = 'apps/player/dist-export/player.js';
if (!existsSync(bundlePath)) {
  console.error('export bundle missing after build');
  process.exit(1);
}

const outDir = allocateOutputDir({ ...(outRoot ? { root: outRoot } : {}), sourceProjectDir: process.cwd() }, story.id).dir;

// Display title for exported shells (browser tab, Windows launcher, Android
// app label): the story's localized title, never a template/sample name.
const displayTitle = locales['zh-CN']?.entries[story.titleKey]
  ?? locales.en?.entries[story.titleKey]
  ?? story.id;
const escXml = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// ---- web payload (shared by all platforms) ----
const payloadDir = platform === 'android' ? join(outDir, 'web') : outDir;
mkdirSync(payloadDir, { recursive: true });
const indexTemplate = readFileSync('apps/player/index.html', 'utf8');
const indexHtml = indexTemplate
  .replace(/<title>[^<]*<\/title>/, `<title>${escXml(displayTitle)}</title>`)
  .replace(
  '<script type="module" src="/src/main.ts"></script>',
  '<script src="vn-data.js"></script>\n<script src="player.js"></script>',
);
if (indexHtml === indexTemplate) {
  console.error('index.html script tag not found for export rewrite');
  process.exit(1);
}
writeFileSync(join(payloadDir, 'index.html'), indexHtml);
cpSync(bundlePath, join(payloadDir, 'player.js'));
const inlineData = { [story.id]: { story: storyRaw, locales } };
writeFileSync(join(payloadDir, 'vn-data.js'), `window.__VN_INLINE__ = ${JSON.stringify(inlineData)};\n`);
const vnOut = join(payloadDir, 'vn', story.id);
mkdirSync(vnOut, { recursive: true });
cpSync(join(storyDir, 'story.json'), join(vnOut, 'story.json'));
cpSync(join(storyDir, 'locales'), join(vnOut, 'locales'), { recursive: true });
cpSync(join(storyDir, 'art'), join(vnOut, 'art'), { recursive: true });
if (existsSync(join(storyDir, 'voice'))) cpSync(join(storyDir, 'voice'), join(vnOut, 'voice'), { recursive: true });
if (existsSync(join(storyDir, 'audio'))) cpSync(join(storyDir, 'audio'), join(vnOut, 'audio'), { recursive: true });
if (existsSync(join(storyDir, 'movie'))) cpSync(join(storyDir, 'movie'), join(vnOut, 'movie'), { recursive: true });
writeFileSync(join(payloadDir, 'LICENSES.txt'), gate.licensesManifest);

const manifest = {
  kind: 'aether-vn-web-package',
  platform,
  storyId: story.id,
  storyVersion: story.version,
  engineVersion: '2.2.0',
  commercial,
  entryUrl: `index.html?vn=${story.id}`,
  fileProtocolCapable: true,
  exportedAt: new Date().toISOString(),
  files: assetRefs.map((a) => ({ path: `vn/${story.id}/${a.name}`, sha256: a.contentHash })),
  validation: { ok: true, issues: validation.issues },
};
writeFileSync(join(payloadDir, 'vn-package.json'), JSON.stringify(manifest, null, 2));

// ---- windows portable wrapper (M8 shape) ----
if (platform === 'windows') {
  writeFileSync(join(outDir, 'launch.html'),
    `<!doctype html><meta charset="utf-8"><title>${escXml(displayTitle)}</title><meta http-equiv="refresh" content="0;url=index.html?vn=${story.id}"><a href="index.html?vn=${story.id}">Start</a>\n`);
  writeFileSync(join(outDir, '启动游戏.bat'), '@echo off\r\nstart "" "%~dp0launch.html"\r\n');
  writeFileSync(join(outDir, 'WINDOWS-README.txt'),
    'Windows portable VN build (prepared on Linux; NOT verified on a real Windows machine — see vn-package.json).\r\n' +
    'Double-click 启动游戏.bat, or open launch.html in a browser. The game runs from file:// (no server needed);\r\n' +
    'serving this folder with any static server also works. Saves use browser localStorage.\r\n');
}

// ---- android wrapper project ----
if (platform === 'android') {
  const androidDir = join(outDir, 'android');
  const appDir = join(androidDir, 'app');
  const mainDir = join(appDir, 'src', 'main');
  const kotlinDir = join(mainDir, 'java', 'tech', 'zhonglike', 'aether', 'vn');
  mkdirSync(kotlinDir, { recursive: true });
  mkdirSync(join(mainDir, 'assets'), { recursive: true });
  // Bundle the web payload into assets (offline).
  cpSync(payloadDir, join(mainDir, 'assets'), { recursive: true });
  writeFileSync(join(androidDir, 'settings.gradle.kts'),
    'rootProject.name = "aether-vn"\ninclude(":app")\n');
  writeFileSync(join(androidDir, 'build.gradle.kts'),
    `// Aether VN Android wrapper — generated by tools/vn-export.mts (engine 2.2.0).
// Build: ./gradlew assembleDebug  (requires Android SDK + JDK 17)
plugins {
    id("com.android.application") version "8.5.2" apply false
    id("org.jetbrains.kotlin.android") version "2.0.20" apply false
}
`);
  writeFileSync(join(appDir, 'build.gradle.kts'),
    `plugins {
    id("com.android.application")
    id("org.jetbrains.kotlin.android")
}

android {
    namespace = "tech.zhonglike.aether.vn"
    compileSdk = 34

    defaultConfig {
        applicationId = "tech.zhonglike.aether.vn"
        minSdk = 24
        targetSdk = 34
        versionCode = 1
        versionName = "1.0.0"
    }
    buildTypes {
        release { isMinifyEnabled = false }
    }
    compileOptions {
        sourceCompatibility = JavaVersion.VERSION_17
        targetCompatibility = JavaVersion.VERSION_17
    }
    kotlinOptions { jvmTarget = "17" }
}

dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
}
`);
  writeFileSync(join(mainDir, 'AndroidManifest.xml'),
    `<?xml version="1.0" encoding="utf-8"?>
<manifest xmlns:android="http://schemas.android.com/apk/res/android">
    <application
        android:label="${escXml(displayTitle)}"
        android:theme="@android:style/Theme.NoTitleBar.Fullscreen"
        android:usesCleartextTraffic="false">
        <activity
            android:name=".MainActivity"
            android:exported="true"
            android:configChanges="orientation|screenSize|keyboardHidden"
            android:screenOrientation="landscape">
            <intent-filter>
                <action android:name="android.intent.action.MAIN" />
                <category android:name="android.intent.category.LAUNCHER" />
            </intent-filter>
        </activity>
    </application>
</manifest>
`);
  writeFileSync(join(kotlinDir, 'MainActivity.kt'),
    `package tech.zhonglike.aether.vn

import android.annotation.SuppressLint
import android.app.Activity
import android.os.Bundle
import android.view.View
import android.webkit.WebChromeClient
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient

/**
 * Offline WebView shell for an Aether visual-novel export.
 * The web build lives in assets/ (index.html + player.js + vn-data.js +
 * vn/<storyId>/...). Save data persists through WebView localStorage
 * (domStorageEnabled), which survives app restarts on-device.
 */
class MainActivity : Activity() {
    private lateinit var webView: WebView

    @SuppressLint("SetJavaScriptEnabled")
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        webView = WebView(this)
        webView.settings.javaScriptEnabled = true
        webView.settings.domStorageEnabled = true
        webView.settings.databaseEnabled = true
        webView.settings.mediaPlaybackRequiresUserGesture = false
        webView.settings.cacheMode = WebSettings.LOAD_DEFAULT
        webView.webViewClient = WebViewClient()
        webView.webChromeClient = WebChromeClient()
        setContentView(webView)
        webView.loadUrl("file:///android_asset/index.html?vn=${story.id}")
    }

    override fun onWindowFocusChanged(hasFocus: Boolean) {
        super.onWindowFocusChanged(hasFocus)
        if (hasFocus) {
            window.decorView.systemUiVisibility =
                View.SYSTEM_UI_FLAG_IMMERSIVE_STICKY or
                View.SYSTEM_UI_FLAG_FULLSCREEN or
                View.SYSTEM_UI_FLAG_HIDE_NAVIGATION
        }
    }

    override fun onBackPressed() {
        if (webView.canGoBack()) webView.goBack() else super.onBackPressed()
    }

    override fun onPause() {
        webView.onPause()
        super.onPause()
    }

    override fun onResume() {
        super.onResume()
        webView.onResume()
    }
}
`);
  writeFileSync(join(androidDir, 'README.md'),
    `# Aether VN — Android wrapper (${story.id})

Generated by \`tools/vn-export.mts --platform android\` (engine 2.2.0).
The complete web build is bundled under \`app/src/main/assets/\` and runs
offline in a fullscreen WebView. Saves persist via WebView localStorage
(domStorageEnabled).

## Build the APK

Requirements: JDK 17, Android SDK (platform 34, build-tools), and
Android Studio (recommended) or a system Gradle 8.x. No Gradle wrapper
is bundled with this generated project; Android Studio generates one
on first import, after which ./gradlew works.

\`\`\`sh
cd android
./gradlew assembleDebug        # debug APK (after wrapper generation)
# or: ./gradlew assembleRelease (sign with your own keystore)
\`\`\`

Output: \`app/build/outputs/apk/debug/app-debug.apk\`.

## Verification status

APK build: NOT VERIFIED in the generating environment (no Android SDK
present). The wrapper project structure and bundled web payload are
verified by automated structure tests; the APK itself must be built
and run on a device/emulator by the publisher.
`);
  writeFileSync(join(androidDir, 'gradle.properties'), 'org.gradle.jvmargs=-Xmx2g\nandroid.useAndroidX=true\n');
}

console.log(`VN export OK (${platform}) -> ${outDir} (open ${platform === 'android' ? 'android/ project' : `index.html?vn=${story.id}`})`);
