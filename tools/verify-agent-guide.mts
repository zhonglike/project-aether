// Guide API-verification: every API-shaped token in the AI authoring guide
// must exist in the generated capability manifest (which is itself built
// from real registries/source). Run:
//   ./node_modules/.bin/tsx tools/verify-agent-guide.mts
//   ./node_modules/.bin/tsx tools/verify-agent-guide.mts --run-examples
// Exit 0 = clean. Violations print file:line and exit 1.
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const manifest = JSON.parse(readFileSync(join(ROOT, 'docs/ai-authoring/capability-manifest.json'), 'utf8'));

const commands = new Set<string>(manifest.commands.map((c: { type: string }) => c.type));
const nodes = new Set<string>(manifest.scripting.nodes.map((n: { type: string }) => n.type));
const routes = new Set<string>(manifest.backend.routes.map((r: { path: string }) => r.path));
// Capabilities are real API surface too (scene.edit, ui.message, ...).
// Plugin permissions and wire methods are capability-shaped API surface
// generated from the real SDK registries.
const capabilities = new Set<string>([
  ...manifest.permissions.commandCapabilities,
  ...manifest.permissions.executorCapabilities.map((c: { capability: string }) => c.capability),
  ...manifest.permissions.scriptCapabilities,
  ...(manifest.plugins?.permissions ?? []).map((p: { id: string }) => p.id),
  ...(manifest.plugins?.apiMethods ?? []).map((m: { method: string }) => m.method),
]);
// Documented field references that share the dotted shape (not commands).
const fieldRefs = new Set<string>(['graph.permissions']);
const fileExtensions = new Set(['mts', 'ts', 'json', 'md', 'sh', 'html', 'txt', 'js', 'css']);
const screaming = new Set<string>([
  ...manifest.errors.map((e: { code: string }) => e.code),
  ...manifest.errors.map((e: { key: string }) => e.key),
  ...manifest.diagnostics.m13Types,
  ...manifest.diagnostics.qaTypes,
  ...manifest.diagnostics.fixRejectCodes,
  ...manifest.assets.licenseDeclarationStates,
  ...manifest.scripting.diagnosticCodes,
  ...(manifest.plugins?.errorCodes ?? []),
  ...(manifest.rpg?.errorCodes ?? []),
  ...(manifest.cards?.errorCodes ?? []),
  ...(manifest.racing?.errorCodes ?? []),
  ...(manifest.rts?.errorCodes ?? []),
  ...(manifest.voxel?.errorCodes ?? []),
  ...(manifest.rhythm?.errorCodes ?? []),
  ...(manifest.anticheat?.errorCodes ?? []),
  'RHY_ERR', 'RHYTHM_SAVE_ERR', 'RHYTHM_SESSION_ERR', 'G10_REPORT', 'G10_PLAN', // real rhythm exports + docs file names
  ...(manifest.agentIntegration?.errorCodes ?? []),
  ...(manifest.agentIntegration?.envVars ?? []),
  'G14_REPORT', // real docs file name
  ...(manifest.versioning?.verdicts ?? []),
  'PLUGIN_SDK', // docs/PLUGIN_SDK.md (real file name)
  'VN_KIRIKIRI_PARITY', 'PLATFORM_MATRIX', 'G1_REPORT', // real docs file names
  'VN_CAPS', 'VN_FORMAT_VERSION', // real @aether/visual-novel exports (manifest generator imports them)
  'TUNING_BOUNDS', 'TUNING_FIELDS', 'MAX_RACE_EVENTS', 'RACE_EVENT_KINDS', 'RACING_ERR', 'RACING_SAVE_ERR', // real racing exports (manifest generator imports them)
  'MAX_RTS_MAP_DIM', 'RTS_STUCK_STEPS', 'RTS_UNSTUCK_STEPS', 'RTS_AI_ISOLATION_STATEMENT', 'RTS_SAVE_ERR', // real rts exports (manifest generator imports them; stuck constants from runtime session)
  'G5_REPORT', 'G8_REPORT', 'G6_REPORT', // real docs file names
  'CHUNK_SIZE', 'CHUNK_VOLUME', 'MAX_WORLD_COORD', 'MAX_CHUNK_COORD', 'VOXEL_REACH', 'VOX_ERR', 'VOXEL_SAVE_ERR', 'VOXEL_OBJECTIVE_ERR', 'VOXEL_BOT_ERR', // real voxel exports (manifest generator imports them; VOXEL_REACH from runtime session)
  'LICENSES', 'HRTF',
  ...manifest.buildExport.buildStates,
  ...manifest.performance.evidenceClasses,
  'DETERMINISTIC', 'RESULT_RECORDED', 'SUPPORTED', 'EXPERIMENTAL', 'UNSUPPORTED',
  'VERIFIED', 'PARTIALLY', 'FIXED_DT', 'ZAO_HUA_HOST_COMPATIBLE',
  'AETHER_DEV', 'AETHER_DATA_DIR', 'AETHER_ACTOR_TOKENS',
  'AETHER_MP_AUTOSTART', 'AETHER_MP_TCP_PORT', 'AETHER_MP_WS_PORT', 'AETHER_MP_HOST', 'AETHER_MP_HOST_PLAYER',
  'GET', 'POST', 'PUT', 'DELETE', 'PATCH', 'JSON', 'HTTP', 'HTTPS', 'WAL',
  'GLB', 'GLTF', 'PNG', 'JPEG', 'WEBP', 'WAV', 'MP3', 'OGG', 'UUID', 'README',
  'ACTION', 'NOT', 'PARTIALLY_VERIFIED', 'NOT_VERIFIED', 'CHROME',
  'AABB', 'PASS', 'FAIL', 'CORS',
  // Real exported constant names (import-verified by the manifest generator).
  'PLAYER_ENTITY_ID', 'CAMERA_ENTITY_ID', 'DEFAULT_PLAYER_CONFIG', 'DEFAULT_BINDINGS',
  'BUILTIN_COMMANDS', 'NODE_DEFS', 'ALL_CAPABILITIES', 'LICENSE_CATALOG', 'GENERATORS',
  'QUALITY_PRESETS', 'FORMAT_SUPPORT', 'ALL_ADAPTERS', 'PRESET_TEMPLATES',
  'DEFAULT_DIAGNOSTICS_CONFIG', 'DEFAULT_QA_CONFIG', 'QA_DETECTOR_VERSION', 'QA_RULES_VERSION',
  'CURRENT_FORMAT_VERSION', 'GRAPH_FORMAT_VERSION', 'BLUEPRINT_FORMAT_VERSION',
  'EXPORT_DISPOSITION_RULES', 'EXPORT_POLICY_VERSION', 'EXPORT_RULES_VERSION', 'MP_PROTOCOL_VERSION', 'MP_ERR', 'ROLE_CAPABILITIES', 'SIM_TICK_RATE',
  'BUILD_MANIFEST_VERSION', 'DURABLE_EVENT_TYPES', 'DURABLE_INTENT_TYPES', 'EXTERNAL_INTENT_TYPES',
  'ERR', 'QA_DETECTOR_VERSION',
]);
const cliNames = new Set<string>(manifest.cli.commands.map((c: { name: string }) => c.name));

const guideFiles = [
  join(ROOT, 'docs/AI_GAME_AUTHORING_GUIDE.md'),
  ...readdirSync(join(ROOT, 'docs/ai-authoring'))
    .filter((f) => f.endsWith('.md'))
    .sort()
    .map((f) => join(ROOT, 'docs/ai-authoring', f)),
];

const violations: string[] = [];
function bad(file: string, line: number, msg: string): void {
  violations.push(`${file.replace(`${ROOT}/`, '')}:${line}: ${msg}`);
}

for (const file of guideFiles) {
  if (!existsSync(file)) { bad(file, 0, 'guide file missing'); continue; }
  const text = readFileSync(file, 'utf8');
  const lines = text.split('\n');
  let inFence = false;
  lines.forEach((raw, idx) => {
    const lineNo = idx + 1;
    if (raw.startsWith('```')) { inFence = !inFence; return; }
    // Code spans (inline) + fenced code are both checked for API tokens.
    const spans: string[] = [];
    if (inFence) spans.push(raw);
    else for (const m of raw.matchAll(/`([^`]+)`/g)) spans.push(m[1]!);
    const stripped = raw.replace(/M\d+(-ACTION-\d+)?/g, 'MX');
    for (const span of spans) {
      const s = span.replace(/M\d+(-ACTION-\d+)?/g, 'MX');
      const isFileRef = (tok: string) => fileExtensions.has(tok.split('.')[1] ?? '');
      for (const m of s.matchAll(/\b(entity|component|graph|terrain|world|asset|ai|prefab|preset|mod)\.[a-zA-Z][a-zA-Z-]*\b/g)) {
        if (isFileRef(m[0]) || fieldRefs.has(m[0])) continue;
        if (!commands.has(m[0]) && !capabilities.has(m[0])) bad(file, lineNo, `unknown M0 command "${m[0]}"`);
      }
      for (const m of s.matchAll(/\bscene\.[a-zA-Z][a-zA-Z-]*\b/g)) {
        if (isFileRef(m[0])) continue;
        if (!commands.has(m[0]) && !nodes.has(m[0]) && !capabilities.has(m[0])) bad(file, lineNo, `unknown scene command/node "${m[0]}"`);
      }
      for (const m of s.matchAll(/\b(event|flow|var|func|math|logic|game|physics|anim|npc|ui|input|audio|net|debug)\.[a-zA-Z][a-zA-Z-]*\b/g)) {
        if (isFileRef(m[0])) continue;
        if (!nodes.has(m[0]) && !capabilities.has(m[0])) bad(file, lineNo, `unknown script node "${m[0]}"`);
      }
      for (const m of s.matchAll(/\/api\/[A-Za-z0-9_/{}/.-]+/g)) {
        const path = m[0].replace(/[.,;:)]+$/, '');
        if (!routes.has(path)) bad(file, lineNo, `unknown backend route "${path}"`);
      }
      for (const m of s.matchAll(/\b[A-Z][A-Z0-9_]{3,}\b/g)) {
        if (!screaming.has(m[0])) bad(file, lineNo, `unknown SCREAMING_SNAKE token "${m[0]}" (not an error/diagnostic/state code in the manifest)`);
      }
      for (const m of s.matchAll(/\baether ([a-z][a-z-]*)\b/g)) {
        if (!cliNames.has(m[1]!)) bad(file, lineNo, `unknown CLI command "aether ${m[1]}"`);
      }
      for (const m of s.matchAll(/\bcli\.ts ([a-z][a-z-]*)\b/g)) {
        if (!cliNames.has(m[1]!)) bad(file, lineNo, `unknown CLI command "${m[1]}"`);
      }
    }
    void stripped;
    // Example + chapter link existence (markdown links).
    for (const m of raw.matchAll(/\]\(([^)]+)\)/g)) {
      const target = m[1]!.split('#')[0]!;
      if (!target || target.startsWith('http') || target.startsWith('mailto:')) continue;
      const resolved = join(dirname(file), target);
      if (!existsSync(resolved)) bad(file, lineNo, `link target missing: ${target}`);
    }
    // Backticked example paths.
    for (const m of raw.matchAll(/`(examples\/[^`]+)`/g)) {
      const resolved = join(dirname(file), m[1]!);
      if (!existsSync(resolved)) bad(file, lineNo, `example file missing: ${m[1]}`);
    }
  });
}

// Generated API reference must cover every command and route.
const apiRef = readFileSync(join(ROOT, 'docs/ai-authoring/10-api-reference.md'), 'utf8');
for (const c of commands) if (!apiRef.includes(`\`${c}\``)) bad('docs/ai-authoring/10-api-reference.md', 0, `command ${c} missing from API reference`);
for (const r of routes) if (!apiRef.includes(`\`${r}\``)) bad('docs/ai-authoring/10-api-reference.md', 0, `route ${r} missing from API reference`);

// Manifest freshness + schema (delegates to the generator's --check).
try {
  execFileSync('./node_modules/.bin/tsx', ['tools/generate-capability-manifest.mts', '--check'], { cwd: ROOT, timeout: 120000, stdio: 'pipe' });
} catch (e) {
  bad('docs/ai-authoring/capability-manifest.json', 0, `manifest freshness/schema check failed: ${String((e as { stdout?: Buffer }).stdout ?? e)}`);
}

if (process.argv.includes('--run-examples')) {
  const examplesDir = join(ROOT, 'docs/ai-authoring/examples');
  for (const f of readdirSync(examplesDir).filter((x) => x.endsWith('.mts')).sort()) {
    try {
      const out = execFileSync('./node_modules/.bin/tsx', [join(examplesDir, f)], { cwd: ROOT, timeout: 180000, stdio: 'pipe' }).toString();
      console.log(`example ${f}: OK`);
      void out;
    } catch (e) {
      bad(`docs/ai-authoring/examples/${f}`, 0, `example failed: ${String((e as { stderr?: Buffer }).stderr ?? e).slice(0, 500)}`);
    }
  }
}

if (violations.length) {
  console.error(`GUIDE VERIFICATION FAILED (${violations.length}):`);
  for (const v of violations.slice(0, 100)) console.error(`  ${v}`);
  process.exit(1);
}
console.log(`guide verification OK: ${guideFiles.length} files, ${commands.size} commands, ${nodes.size} nodes, ${routes.size} routes`);
