// Capability manifest generator for the AI game authoring guide.
//
// Method (no invented APIs):
// - Runtime introspection of real registries: BUILTIN_COMMANDS,
//   builtinRegistry() component schemas, NODE_DEFS, LICENSE_CATALOG,
//   GENERATORS, PRESET_TEMPLATES, QUALITY_PRESETS, DEFAULT_BINDINGS, ERR.
// - Source parsing where no runtime registry exists: backend routes +
//   request models (services/backend/app/main.py), CLI surface
//   (tools/cli/src/cli.ts), command parameter names (static analysis of
//   validate/apply in commands.ts), diagnostic/compile codes, unions.
// - Every curated function name below is import-verified: generation
//   FAILS if a named export does not exist.
// - Output is validated against docs/ai-authoring/capability-manifest.schema.json.
//
// Usage:
//   ./node_modules/.bin/tsx tools/generate-capability-manifest.mts          (write)
//   ./node_modules/.bin/tsx tools/generate-capability-manifest.mts --check  (drift check)
import { readFileSync, writeFileSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';

import {
  BUILTIN_COMMANDS, builtinRegistry, LICENSE_CATALOG, ERR, RPG_ERR, CARDS_ERR, RACING_ERR, RTS_ERR, VOX_ERR, RHY_ERR,
  CHUNK_SIZE, CHUNK_VOLUME, MAX_WORLD_COORD, MAX_CHUNK_COORD,
  MAX_RTS_MAP_DIM, MAX_RTS_TOWER_DEFS, MAX_RTS_ENEMY_DEFS, MAX_RTS_WAVES, MAX_RTS_GROUPS_PER_WAVE,
  MAX_RTS_COUNT_PER_GROUP, MAX_RTS_TOWER_LEVELS,
  TUNING_BOUNDS, TUNING_FIELDS, MAX_RACE_EVENTS, RACE_EVENT_KINDS,
  CURRENT_FORMAT_VERSION, diagnoseScene, diagnoseQa, qaReportAsDiagnosticReport,
  planBatchFix, auditWorld,
  DEFAULT_DIAGNOSTICS_CONFIG, DEFAULT_QA_CONFIG, QA_DETECTOR_VERSION, QA_RULES_VERSION,
  judgeLicense, checkExport, emptyScene,
  computeExportDisposition, EXPORT_POLICY_VERSION, EXPORT_RULES_VERSION, EXPORT_DISPOSITION_RULES,
} from '../packages/engine-core/src/index.js';
import {
  NODE_DEFS, ALL_CAPABILITIES, GRAPH_FORMAT_VERSION, compileGraph, parseGraph, emptyGraph,
  DURABLE_EVENT_TYPES, DURABLE_INTENT_TYPES, EXTERNAL_INTENT_TYPES,
} from '../packages/scripting/src/index.js';
import {
  GameRuntime, GameState, PlayerController, NpcAgent, AudioEngine, GameUi,
  InputSource, ScriptedInput, MemorySaveStorage, FIXED_DT, PLAYER_ENTITY_ID,
  CAMERA_ENTITY_ID, DEFAULT_PLAYER_CONFIG, DEFAULT_BINDINGS, createHud, parseSave,
  playerConfigFromScene,
} from '../packages/runtime/src/index.js';
import {
  buildProject, verifyManifest, allocateOutputDir, convertToForgeax, compareBehavior,
  computeBuildDisposition, BUILD_MANIFEST_VERSION,
} from '../packages/build-export/src/index.js';
import {
  MultiplayerServer, MultiplayerClient, SessionManager, AuthoritativeSim,
  MP_PROTOCOL_VERSION, MP_ERR, parseClientMessage, listenTcp, listenWs,
  connectTcp, connectWs, createInProcessPair, ROLE_CAPABILITIES, SIM_TICK_RATE,
} from '../packages/multiplayer/src/index.js';
import { VnRuntime, validateStory, evalCondition, VN_FORMAT_VERSION, VN_CAPS } from '../packages/visual-novel/src/index.js';
import { RACING_RESTORE_ERR, RACING_SAVE_ERR, createAiDriver, buildRacingView, encodeRacingSaveSlice, decodeRacingSaveSlice } from '../packages/racing/src/index.js';
import { RTS_SAVE_ERR, RTS_AI_ISOLATION_STATEMENT, buildRtsHudView, previewTowerPlacement, encodeRtsSaveSlice, decodeRtsSaveSlice, runRtsAutoBot, validateRtsBotPlan } from '../packages/rts/src/index.js';
import { VOXEL_SAVE_ERR, VOXEL_OBJECTIVE_ERR, VOXEL_BOT_ERR, buildVoxelHudView, encodeVoxelSaveSlice, decodeVoxelSaveSlice, runVoxelObjectiveBot, validateVoxelObjectives, validateVoxelObjectiveState } from '../packages/voxel/src/index.js';
import { DEFAULT_RULESET, AntiCheatEngine, validateRuleSet, generateCompetitiveSeed, scanForLeaks, replayEvidencePackage } from '../packages/anticheat/src/index.js';
import { RHYTHM_SAVE_ERR, buildRhythmView, encodeRhythmSaveSlice, decodeRhythmSaveSlice, musicSchedule, rhythmSampleDatabase } from '../packages/rhythm/src/index.js';
import { RHYTHM_SESSION_ERR } from '../packages/runtime/src/rhythm-session.js';
import {
  generateWorld, demoBlueprint, PRESET_TEMPLATES, buildPresetBlueprint,
  planFromRequirement, parseBlueprint, BLUEPRINT_FORMAT_VERSION,
} from '../packages/world-builder/src/index.js';
import { GENERATORS, gateGlbBytes, writeGlb } from '../packages/modeling/src/index.js';
import { FORMAT_SUPPORT, detectFormat, validateAsset } from '../packages/asset-pipeline/src/index.js';
import { ALL_ADAPTERS, LibraryStore } from '../packages/asset-library/src/index.js';
import { QUALITY_PRESETS, runBenchmark, runFormalBenchmark } from '../packages/perf-lab/src/index.js';
import {
  PERMISSION_CATALOG, PLUGIN_API_METHODS, PLUGIN_ERR, SDK_VERSION,
  PLUGIN_PROTOCOL_VERSION, parseManifest, checkCompatibility, definePlugin,
} from '../packages/plugin-sdk/src/index.js';
import { runDoctor } from './cli/src/doctor.js';
import { checkForUpdate } from './cli/src/update-check.js';
import {
  ENGINE_VERSION as VERSIONING_ENGINE_VERSION, SDK_VERSION as VERSIONING_SDK_VERSION,
  VERSION_NUMBERING_RULE, VersionStore, BackupStore, BACKUP_FORMAT_VERSION,
  BACKUP_STORE_FORMAT_VERSION, assessCompatibility, assessEngineLine,
  assessProjectOpen, listFormats, migrateData, nextFeatureVersion, nextPatchVersion,
  versionBumpKind, versionInfo,
} from '../packages/versioning/src/index.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const MANIFEST_PATH = join(ROOT, 'docs/ai-authoring/capability-manifest.json');
const SCHEMA_PATH = join(ROOT, 'docs/ai-authoring/capability-manifest.schema.json');
const API_REF_PATH = join(ROOT, 'docs/ai-authoring/10-api-reference.md');
const GENERATOR_VERSION = '1.0.0';

function fail(msg: string): never { throw new Error(`manifest generation failed: ${msg}`); }
function read(rel: string): string { return readFileSync(join(ROOT, rel), 'utf8'); }
function mustFn(name: string, v: unknown): void { if (typeof v !== 'function') fail(`expected function export ${name}`); }

// Import-verified function surface (generation fails if any disappears).
for (const [n, v] of Object.entries({
  diagnoseScene, diagnoseQa, qaReportAsDiagnosticReport, planBatchFix, auditWorld,
  judgeLicense, checkExport,
  emptyScene, compileGraph, parseGraph, emptyGraph, createHud, parseSave,
  playerConfigFromScene, buildProject,
  verifyManifest, allocateOutputDir, convertToForgeax, compareBehavior,
  generateWorld, demoBlueprint, buildPresetBlueprint, planFromRequirement,
  parseBlueprint, gateGlbBytes, writeGlb, detectFormat, validateAsset,
  runBenchmark, runFormalBenchmark, runDoctor, checkForUpdate,
  computeExportDisposition, computeBuildDisposition, parseClientMessage,
  listenTcp, listenWs, connectTcp, connectWs, createInProcessPair,
  assessCompatibility, assessEngineLine, assessProjectOpen, listFormats,
  migrateData, nextFeatureVersion, nextPatchVersion, versionBumpKind, versionInfo,
})) mustFn(n, v);
for (const [n, v] of Object.entries({ GameRuntime, GameState, PlayerController, NpcAgent, AudioEngine, GameUi, InputSource, ScriptedInput, MemorySaveStorage, LibraryStore, MultiplayerServer, MultiplayerClient, SessionManager, AuthoritativeSim, VersionStore })) {
  if (typeof v !== 'function') fail(`expected class export ${n}`);
}

// ---- commands: runtime registry + static param analysis --------------------
function parseCommandParams(): Map<string, { required: string[]; optional: string[] }> {
  const src = read('packages/engine-core/src/commands.ts');
  const start = src.indexOf('export const BUILTIN_COMMANDS');
  const end = src.indexOf('export class CommandRegistry');
  if (start < 0 || end < 0) fail('BUILTIN_COMMANDS region not found');
  const region = src.slice(start, end);
  const parts = region.split(/\n  \{\n(?:    \/\/[^\n]*\n)*    type: '/).slice(1);
  const out = new Map<string, { required: string[]; optional: string[] }>();
  for (const part of parts) {
    const type = part.slice(0, part.indexOf("'"));
    const required = new Set<string>();
    const optional = new Set<string>();
    for (const m of part.matchAll(/\b(?:str|num|pointParam)\(params, '([^']+)'\)/g)) required.add(m[1]!);
    if (/pathPoints\(params\)/.test(part)) required.add('points');
    for (const m of part.matchAll(/params\['([^']+)'\]/g)) {
      if (!required.has(m[1]!)) optional.add(m[1]!);
    }
    // entity.create: entityId is canonicalized/injected when absent.
    if (type === 'entity.create') { required.delete('entityId'); optional.add('entityId'); }
    out.set(type, { required: [...required].sort(), optional: [...optional].sort() });
  }
  return out;
}

const cmdParams = parseCommandParams();
const runtimeTypes = BUILTIN_COMMANDS.map((c) => c.type).sort();
const parsedTypes = [...cmdParams.keys()].sort();
if (JSON.stringify(runtimeTypes) !== JSON.stringify(parsedTypes)) {
  fail(`command type mismatch runtime=${runtimeTypes.join(',')} parsed=${parsedTypes.join(',')}`);
}
const commands = BUILTIN_COMMANDS.map((c) => ({
  type: c.type,
  capability: c.capability,
  determinism: c.determinism,
  requiredParams: cmdParams.get(c.type)!.required,
  optionalParams: cmdParams.get(c.type)!.optional,
  paramsSource: 'static-analysis: str()/num()/pointParam()/pathPoints() reads in validate/apply/footprint (packages/engine-core/src/commands.ts)',
  undoable: true,
  hasRevalidate: typeof c.revalidate === 'function',
  hasAssetRefs: typeof c.assetRefs === 'function',
})).sort((a, b) => a.type.localeCompare(b.type));

// ---- components -------------------------------------------------------------
const registry = builtinRegistry();
const components = registry.types().sort().map((type) => {
  const schema = registry.get(type)!;
  return {
    type,
    fields: Object.entries(schema.fields).map(([name, f]) => ({
      name, type: f.type, default: f.default,
      ...(f.min !== undefined ? { min: f.min } : {}),
      ...(f.max !== undefined ? { max: f.max } : {}),
    })),
  };
});

// ---- scripting ---------------------------------------------------------------
function parseErrCodes(rel: string): string[] {
  const src = read(rel);
  const codes = new Set<string>();
  for (const m of src.matchAll(/\b(?:err|warn)\('([A-Z_]+)'/g)) codes.add(m[1]!);
  return [...codes].sort();
}
const scriptNodes = NODE_DEFS.map((d) => ({
  type: d.type, category: d.category, title: d.title, kind: d.kind,
  ...(d.capability ? { capability: d.capability } : {}),
  ...(d.eventType ? { eventType: d.eventType } : {}),
  ...(d.persistence ? { persistence: d.persistence } : {}),
  ...(d.external ? { external: true } : {}),
  inputs: d.inputs.map((p) => ({ name: p.name, type: p.type, ...(p.required ? { required: true } : {}), ...(p.default !== undefined ? { default: p.default } : {}) })),
  outputs: d.outputs.map((p) => ({ name: p.name, type: p.type, ...(p.default !== undefined ? { default: p.default } : {}) })),
  params: d.params.map((p) => ({ name: p.name, type: p.type, ...(p.required ? { required: true } : {}), ...(p.default !== undefined ? { default: p.default } : {}), ...(p.options ? { options: p.options } : {}) })),
})).sort((a, b) => a.type.localeCompare(b.type));

// ---- backend routes + request models -----------------------------------------
function parseBackend(): { routes: unknown[]; requestModels: Record<string, unknown> } {
  const src = read('services/backend/app/main.py');
  const models: Record<string, { fields: { name: string; type: string; required: boolean; default?: string }[] }> = {};
  for (const m of src.matchAll(/^class (\w+)\(BaseModel\):\n((?:^[ \t]+.*\n?)+)/gm)) {
    const fields = [];
    for (const line of m[2]!.split('\n')) {
      const fm = line.match(/^\s+(\w+):\s*([^=\n]+?)(?:\s*=\s*(.+))?$/);
      if (!fm) continue;
      fields.push({
        name: fm[1]!, type: fm[2]!.trim(), required: fm[3] === undefined,
        ...(fm[3] !== undefined ? { default: fm[3]!.trim() } : {}),
      });
    }
    models[m[1]!] = { fields };
  }
  const routes: { method: string; path: string; handler: string; auth: string; requestModel?: string }[] = [];
  const lines = src.split('\n');
  for (let i = 0; i < lines.length; i++) {
    const rm = lines[i]!.match(/^@app\.(get|post|put|delete|patch)\("([^"]+)"\)/);
    if (!rm) continue;
    const defLine = lines[i + 1] ?? '';
    const dm = defLine.match(/^def (\w+)\((.*)\)/);
    const handler = dm ? dm[1]! : 'unknown';
    const sig = dm ? dm[2]! : '';
    const body = lines.slice(i + 2, i + 8).join('\n');
    const auth = /authenticate\(/.test(body) ? 'token' : 'public';
    const modelMatch = sig.match(/body:\s*(\w+)/);
    routes.push({
      method: rm[1]!.toUpperCase(), path: rm[2]!, handler, auth,
      ...(modelMatch ? { requestModel: modelMatch[1]! } : {}),
    });
  }
  if (routes.length === 0) fail('no backend routes parsed');
  return { routes, requestModels: models };
}
const backend = parseBackend();

// ---- CLI ----------------------------------------------------------------------
function parseCli(): { commands: unknown[]; doctorChecks: { id: string; title: string }[] } {
  const src = read('tools/cli/src/cli.ts');
  for (const c of ['doctor', 'update-check', 'version', 'backup', 'mcp']) {
    if (!src.includes(`cmd === '${c}'`)) fail(`CLI command ${c} not found in cli.ts`);
  }
  const doctorOptions = [...src.matchAll(/a === '(--[a-z-]+)'/g)].map((m) => m[1]!);
  const report = runDoctor({ projectDir: ROOT });
  return {
    commands: [
      {
        name: 'doctor',
        usage: 'aether doctor [--project <dir>] [--json] [--strict]',
        options: [...new Set(doctorOptions.filter((o) => ['--project', '--json', '--strict'].includes(o)))].sort(),
        exitCodes: { '0': 'healthy', '1': 'problems found', '2': 'check failed / usage error' },
        mutates: false,
        notes: 'Read-only health check; prints fix suggestions, never executes them.',
      },
      {
        name: 'update-check',
        usage: 'aether update-check [--project <dir>] [--data-dir <dir>] [--json] [--timeout-ms <n>]',
        options: [...new Set(doctorOptions.filter((o) => ['--project', '--data-dir', '--json', '--timeout-ms'].includes(o)))].sort(),
        exitCodes: { '0': 'always (a failed check never blocks startup)' },
        mutates: true,
        notes: 'Writes <data-dir>/update-status.json. Must run at every engine startup; never auto-updates.',
      },
      {
        name: 'version',
        usage: 'aether version <info|list|diff|audit|check|migrate|snapshot|rollback> --project <dir> [--json] [--project-id <id>] [--label <text>] [--from <n>] [--to <n>] [--file <scene.json>] [--actor <name>]',
        options: [...new Set(doctorOptions.filter((o) => ['--project', '--project-id', '--json', '--label', '--from', '--to', '--file', '--actor'].includes(o)))].sort(),
        exitCodes: { '0': 'ok (check: compatible or migration required)', '1': 'check/audit failed or rollback incomplete', '2': 'usage error' },
        mutates: true,
        notes: 'M18 version management. info/list/diff/audit/check are read-only; migrate/snapshot/rollback mutate. Snapshot/rollback refuse scenes held by a Core Host and always preserve newer data first; restore applies through the M0 scene.restoreVersion command.',
      },
      {
        name: 'backup',
        usage: 'aether backup <create|list|verify|restore|restore-new|rollback-restore|drill|prune> --project <dir> [--json] [--project-id <id>] [--label <text>] [--backup <id>] [--keep-last <n>] [--target <dir>] [--actor <name>]',
        options: [...new Set(doctorOptions.filter((o) => ['--project', '--project-id', '--json', '--label', '--backup', '--keep-last', '--target', '--actor'].includes(o)))].sort(),
        exitCodes: { '0': 'ok', '1': 'verify/drill failed, restore incomplete or refused, prune refused', '2': 'usage error' },
        mutates: true,
        notes: 'M28 disaster recovery (offline path). list is read-only; verify/drill never touch live data. create/restore/prune refuse scenes held by a Core Host (use the backend/editor for live projects). Restore always creates a pre-restore recovery point, keeps post-backup permission revocations revoked, and reports partial failure per scene with the journal retained for resume/rollback.',
      },
      {
        name: 'mcp',
        usage: 'aether mcp <serve|grant|revoke|list|audit-verify> [--backend <url>] [--data-dir <dir>] [--mcp-data-dir <dir>] [--agent <id>] [--capability <read|edit|admin>] [--project <id|*>] [--grant <id>] [--expires-days <n>] [--json]',
        options: [...new Set(doctorOptions.filter((o) => ['--backend', '--data-dir', '--mcp-data-dir', '--agent', '--capability', '--project', '--grant', '--expires-days', '--json'].includes(o)))].sort(),
        exitCodes: { '0': 'ok', '1': 'grant/revoke partially failed or audit chain broken', '2': 'usage error' },
        mutates: true,
        notes: 'G14 agent integration. serve runs the stdio MCP server (@aether/mcp-server). grant/revoke manage owner-issued agent grants (MCP admission + executor scene caps; revoke removes both caps). audit-verify re-walks the per-agent hash-chained MCP audit logs. See docs/ai-authoring/21-agent-mcp.md.',
      },
    ],
    doctorChecks: report.checks.map((c) => ({ id: c.id, title: c.title })),
  };
}
const cli = parseCli();

// ---- runtime surface ------------------------------------------------------------
function protoSurface(cls: { prototype: object }): { methods: string[]; getters: string[] } {
  const methods: string[] = [];
  const getters: string[] = [];
  for (const name of Object.getOwnPropertyNames(cls.prototype)) {
    if (name === 'constructor') continue;
    const desc = Object.getOwnPropertyDescriptor(cls.prototype, name)!;
    if (desc.get) getters.push(name);
    else if (typeof desc.value === 'function' && !name.startsWith('#')) methods.push(name);
  }
  return { methods: methods.sort(), getters: getters.sort() };
}
function unionMembers(rel: string, typeName: string): string[] {
  const src = read(rel);
  const m = src.match(new RegExp(`(?:export )?type ${typeName} =([\\s\\S]*?);`));
  if (!m) fail(`union ${typeName} not found in ${rel}`);
  return [...m[1]!.matchAll(/'([^']+)'/g)].map((x) => x[1]!);
}
function parseSfxNames(): string[] {
  const names = new Set<string>();
  const audio = read('packages/runtime/src/audio.ts');
  const freqBlock = audio.match(/const freqs: Record<string, \[number, number\]> = \{([\s\S]*?)\};/);
  if (freqBlock) for (const m of freqBlock[1]!.matchAll(/(\w+):/g)) names.add(m[1]!);
  const gr = read('packages/runtime/src/game-runtime.ts');
  for (const m of gr.matchAll(/playSfx\('([^']+)'\)/g)) names.add(m[1]!);
  return [...names].sort();
}
function parsePrimitives(): string[] {
  const src = read('packages/renderer/src/three-backend.ts');
  const block = src.match(/export function buildPrimitive[\s\S]*?\n\}/);
  if (!block) fail('buildPrimitive not found');
  const kinds = [...block[0].matchAll(/case '([^']+)':/g)].map((m) => m[1]!);
  return [...kinds, 'box (default for empty/unknown primitive)'].sort();
}
function parseTerrainPresets(): string[] {
  const src = read('packages/engine-core/src/commands.ts');
  const m = src.match(/\[('plains'[\s\S]*?)\]\.includes\(preset\)/);
  if (!m) fail('terrain presets not found');
  return [...m[1]!.matchAll(/'([^']+)'/g)].map((x) => x[1]!);
}

// ---- platforms (parsed from PLATFORM_MATRIX.md) ---------------------------------
function parsePlatforms(): { platform: string; state: string; evidence: string }[] {
  const src = read('docs/PLATFORM_MATRIX.md');
  const out = [];
  for (const line of src.split('\n')) {
    const m = line.match(/^\| ([^|]+) \| ([^|]+) \| ([^|]+) \|$/);
    if (!m || m[1]!.includes('平台') || m[1]!.includes('---')) continue;
    out.push({ platform: m[1]!.trim(), state: m[2]!.trim(), evidence: m[3]!.trim() });
  }
  if (out.length === 0) fail('platform matrix parse empty');
  return out;
}

// ---- package dependencies ---------------------------------------------------------
function parsePackageDeps(): Record<string, string[]> {
  const dirs = ['packages/agent-tools', 'packages/asset-library', 'packages/asset-pipeline', 'packages/build-export', 'packages/editor-ui', 'packages/engine-core', 'packages/external-tools', 'packages/modeling', 'packages/multiplayer', 'packages/perf-lab', 'packages/physics', 'packages/preview', 'packages/providers', 'packages/qa-lab', 'packages/renderer', 'packages/runtime', 'packages/scripting', 'packages/terrain', 'packages/visual-novel', 'packages/world-builder', 'apps/editor', 'apps/player'];
  const out: Record<string, string[]> = {};
  for (const d of dirs) {
    const p = join(ROOT, d, 'package.json');
    if (!existsSync(p)) continue;
    const pkg = JSON.parse(readFileSync(p, 'utf8')) as { name: string; dependencies?: Record<string, string> };
    out[pkg.name] = Object.keys(pkg.dependencies ?? {}).sort();
  }
  return out;
}

const rootPkg = JSON.parse(read('package.json')) as { version: string };
const executorSrc = read('packages/engine-core/src/executor.ts');
const grantsMatch = executorSrc.match(/initialGrants \?\? \{ owner: \[([^\]]+)\]/);
const defaultOwnerGrants = grantsMatch ? [...grantsMatch[1]!.matchAll(/'([^']+)'/g)].map((m) => m[1]!) : fail('default grants not found');
const buildStates = unionMembers('packages/build-export/src/states.ts', 'BuildState');
const targetMatch = read('packages/build-export/src/pipeline.ts').match(/target: '([^']+)' \| '([^']+)'/);
if (!targetMatch) fail('build targets not found');

const manifest = {
  manifestVersion: 1,
  generator: {
    script: 'tools/generate-capability-manifest.mts',
    version: GENERATOR_VERSION,
    method: 'Runtime registry introspection (BUILTIN_COMMANDS, builtinRegistry, NODE_DEFS, LICENSE_CATALOG, GENERATORS, PRESET_TEMPLATES, QUALITY_PRESETS) + source parsing (backend routes/models, CLI, command params, diagnostic codes, unions). Generation fails if any curated export is missing or runtime/parsed command sets diverge.',
    regenerate: './node_modules/.bin/tsx tools/generate-capability-manifest.mts',
    check: './node_modules/.bin/tsx tools/generate-capability-manifest.mts --check',
  },
  engine: {
    name: 'Project Aether 2.0',
    version: rootPkg.version,
    sceneFormatVersion: CURRENT_FORMAT_VERSION,
    graphFormatVersion: GRAPH_FORMAT_VERSION,
    blueprintFormatVersion: BLUEPRINT_FORMAT_VERSION,
    buildManifestVersion: BUILD_MANIFEST_VERSION,
  },
  platforms: parsePlatforms(),
  permissions: {
    commandCapabilities: [...new Set(commands.map((c) => c.capability))].sort(),
    executorCapabilities: [
      { capability: 'scene.edit', usedBy: 'all built-in commands; undo/redo', source: 'packages/engine-core/src/commands.ts + executor.ts' },
      { capability: 'scene.force-undo', usedBy: 'undo({force:true}) with explicit confirm', source: 'packages/engine-core/src/executor.ts' },
      { capability: 'scene.admin', usedBy: 'scene.restoreVersion (M18 version rollback/restore); default owner grant; plugins cannot obtain it via the M27 catalog', source: 'packages/engine-core/src/commands.ts + executor.ts' },
    ],
    defaultGrants: { owner: defaultOwnerGrants },
    scriptCapabilities: ALL_CAPABILITIES,
    notes: 'Command permission is checked at commit position against PermissionState epoch. Script effect nodes additionally require their capability in graph.permissions and adapter grant at runtime.',
  },
  commands,
  components,
  scripting: {
    nodes: scriptNodes,
    diagnosticCodes: [...new Set([...parseErrCodes('packages/scripting/src/compiler.ts'), ...parseErrCodes('packages/scripting/src/graph.ts')])].sort(),
    durableEventTypes: [...DURABLE_EVENT_TYPES].sort(),
    durableIntentTypes: [...DURABLE_INTENT_TYPES].sort(),
    externalIntentTypes: [...EXTERNAL_INTENT_TYPES].sort(),
    inputBindingRule: 'A data input binds to its incoming edge, else to a same-named node param, else to the port default / type zero. Required inputs with none of these fail compilation with MISSING_INPUT.',
    functions: [
      { name: 'parseGraph', module: '@aether/scripting (packages/scripting/src/graph.ts)' },
      { name: 'compileGraph', module: '@aether/scripting (packages/scripting/src/compiler.ts)' },
      { name: 'emptyGraph', module: '@aether/scripting (packages/scripting/src/graph.ts)' },
    ],
  },
  backend: {
    auth: {
      tokenHeader: 'X-Aether-Token',
      actorHeader: 'X-Aether-Actor',
      notes: 'Token lives in <data-dir>/backend-token (0600). GET /api/dev/session returns it only when AETHER_DEV=1. Actor defaults to owner; extra actors via AETHER_ACTOR_TOKENS.',
    },
    requestModels: backend.requestModels,
    routes: backend.routes,
  },
  cli: { commands: cli.commands, doctorChecks: cli.doctorChecks },
  versioning: {
    engineVersion: VERSIONING_ENGINE_VERSION,
    sdkVersion: VERSIONING_SDK_VERSION,
    versionRule: VERSION_NUMBERING_RULE,
    verdicts: unionMembers('packages/versioning/src/compat.ts', 'CompatVerdict'),
    bumpKinds: unionMembers('packages/versioning/src/registry.ts', 'VersionBumpKind'),
    formats: listFormats().map((f) => ({
      formatId: f.formatId,
      domain: f.domain,
      currentVersion: f.currentVersion,
      minReadableVersion: f.minReadableVersion,
      legacyZeroWhenMissing: f.legacyZeroWhenMissing,
      migrationSteps: f.migrationSteps,
      description: f.description,
    })),
    functions: [
      { name: 'versionInfo', module: '@aether/versioning (registry.ts)' },
      { name: 'assessCompatibility', module: '@aether/versioning (compat.ts)' },
      { name: 'assessEngineLine', module: '@aether/versioning (compat.ts)' },
      { name: 'assessProjectOpen', module: '@aether/versioning (compat.ts)' },
      { name: 'migrateData', module: '@aether/versioning (migrations.ts)' },
      { name: 'nextFeatureVersion', module: '@aether/versioning (registry.ts)' },
      { name: 'nextPatchVersion', module: '@aether/versioning (registry.ts)' },
      { name: 'versionBumpKind', module: '@aether/versioning (registry.ts)' },
    ],
    classes: { VersionStore: protoSurface(VersionStore) },
    notes: 'Four version domains stay distinct: engine (X.Y.Z numbering rule), project (monotonic snapshot counter + manifest format), resource (registered data formats + per-asset content versions), SDK (plugin API version). Compatibility verdicts are explicit; rollback preserves newer data first and restores only through the M0 scene.restoreVersion command (capability scene.admin).',
  },
  backups: {
    backupFormatVersion: BACKUP_FORMAT_VERSION,
    backupStoreFormatVersion: BACKUP_STORE_FORMAT_VERSION,
    classes: { BackupStore: protoSurface(BackupStore) },
    restoreModes: ['in-place', 'fresh'],
    backupKinds: ['full', 'pre-restore'],
    notes: 'M28 disaster recovery on M18 mechanisms (no second version authority). Backups are content-addressed: every backup is logically full (per-file sha256 manifest) while storage is incremental via blob dedup. Each backup point anchors an M18 snapshot and copies the version/audit store. Restore verifies before touching live data, refuses incompatible backups with a compat.reject audit record, creates a pre-restore recovery point, swaps scene dirs under a journal (interruption leaves an explicit resumable/rollbackable state), applies permission tombstones so post-backup revocations never resurrect (tombstone epochs exceed the pre-restore live epoch), and reports partial failure per scene — never as overall success. Prune verifies the newest kept backup first and never deletes the last usable backup. All backup/restore/verify/drill/prune events enter the M18 hash-chain audit; the live chain is preserved and extended across in-place restore. Backend restore-class endpoints require scene.admin on every project scene (default-deny).',
  },
  runtime: {
    fixedDt: FIXED_DT,
    playerEntityId: PLAYER_ENTITY_ID,
    cameraEntityId: CAMERA_ENTITY_ID,
    defaultPlayerConfig: DEFAULT_PLAYER_CONFIG,
    inputActions: [...new Set(Object.values(DEFAULT_BINDINGS))].sort(),
    defaultBindings: DEFAULT_BINDINGS,
    sfxNames: parseSfxNames(),
    questObjectiveKinds: ['collect', 'reach', 'talk'],
    npcModes: unionMembers('packages/runtime/src/npc-agent.ts', 'NpcMode'),
    animStates: unionMembers('packages/runtime/src/player.ts', 'AnimState'),
    saveFormatVersion: 1,
    classes: {
      GameRuntime: protoSurface(GameRuntime),
      GameState: protoSurface(GameState),
      PlayerController: protoSurface(PlayerController),
      NpcAgent: protoSurface(NpcAgent),
      AudioEngine: protoSurface(AudioEngine),
      GameUi: protoSurface(GameUi),
      InputSource: protoSurface(InputSource),
      ScriptedInput: protoSurface(ScriptedInput),
      MemorySaveStorage: protoSurface(MemorySaveStorage),
    },
    functions: [
      { name: 'createHud', module: '@aether/runtime (packages/runtime/src/game-ui.ts)' },
      { name: 'parseSave', module: '@aether/runtime (packages/runtime/src/game-state.ts)' },
      { name: 'playerConfigFromScene', module: '@aether/runtime (packages/runtime/src/player.ts)' },
    ],
  },
  diagnostics: {
    m13Types: unionMembers('packages/engine-core/src/diagnostics.ts', 'DiagnosticType').filter((t) => !t.includes('_') || ['ROAD_DISCONNECTED', 'BRIDGE_DISCONNECTED', 'BRIDGE_END_FLOATING', 'BRIDGE_END_BURIED', 'BRIDGE_BURIED', 'OUT_OF_BOUNDS'].includes(t)),
    qaClasses: unionMembers('packages/engine-core/src/qa-detectors.ts', 'QaDetectorClass'),
    qaTypes: unionMembers('packages/engine-core/src/diagnostics.ts', 'DiagnosticType').filter((t) => t.includes('_') && !['ROAD_DISCONNECTED', 'BRIDGE_DISCONNECTED', 'BRIDGE_END_FLOATING', 'BRIDGE_END_BURIED', 'BRIDGE_BURIED', 'OUT_OF_BOUNDS'].includes(t)),
    detectorVersion: QA_DETECTOR_VERSION,
    rulesVersion: QA_RULES_VERSION,
    fixRejectCodes: unionMembers('packages/engine-core/src/diagnostics-fix.ts', 'FixRejectCode'),
    defaultConfig: DEFAULT_DIAGNOSTICS_CONFIG,
    qaDefaultConfig: DEFAULT_QA_CONFIG,
    functions: [
      { name: 'diagnoseScene', module: '@aether/engine-core (diagnostics.ts)', writesScene: false },
      { name: 'diagnoseQa', module: '@aether/engine-core (qa-detectors.ts)', writesScene: false },
      { name: 'qaReportAsDiagnosticReport', module: '@aether/engine-core (qa-detectors.ts)', writesScene: false },
      { name: 'planBatchFix', module: '@aether/engine-core (diagnostics-fix.ts)', writesScene: false, notes: 'Pure planner; execution only via authorized M0 transaction.' },
      { name: 'auditWorld', module: '@aether/engine-core (world-audit.ts)', writesScene: false },
    ],
  },
  assets: {
    primitives: parsePrimitives(),
    formats: Object.entries(FORMAT_SUPPORT).map(([format, v]) => ({ format, level: v.level, note: v.note })).sort((a, b) => a.format.localeCompare(b.format)),
    generators: GENERATORS.map((g) => ({
      id: g.id,
      params: g.params.map((p) => ({ name: p.name, type: p.type, ...(p.default !== undefined ? { default: p.default } : {}), ...(p.min !== undefined ? { min: p.min } : {}), ...(p.max !== undefined ? { max: p.max } : {}), ...(p.options ? { options: p.options } : {}) })),
    })).sort((a, b) => a.id.localeCompare(b.id)),
    licenseCatalog: Object.entries(LICENSE_CATALOG).map(([id, v]) => ({ id, name: v.name, url: v.url, commercialUse: v.terms.commercialUse, attributionRequired: v.terms.attributionRequired })).sort((a, b) => a.id.localeCompare(b.id)),
    licenseMenus: ['commercial', 'noncommercial', 'unverified'],
    licenseDeclarationStates: unionMembers('packages/engine-core/src/license.ts', 'LicenseDeclarationState'),
    adapters: ALL_ADAPTERS.map((a) => ({ id: a.id })),
    functions: [
      { name: 'detectFormat', module: '@aether/asset-pipeline' },
      { name: 'validateAsset', module: '@aether/asset-pipeline' },
      { name: 'judgeLicense', module: '@aether/engine-core (license.ts)' },
      { name: 'checkExport', module: '@aether/engine-core (export-gate.ts)' },
      { name: 'gateGlbBytes', module: '@aether/modeling (quality gate)' },
      { name: 'writeGlb', module: '@aether/modeling (gltf.ts)' },
    ],
    classes: { LibraryStore: protoSurface(LibraryStore) },
  },
  worldBuilder: {
    presets: PRESET_TEMPLATES,
    poiKinds: unionMembers('packages/world-builder/src/blueprint.ts', 'BlueprintPoiKind'),
    terrainPresets: parseTerrainPresets(),
    functions: [
      { name: 'generateWorld', module: '@aether/world-builder (generate.ts)' },
      { name: 'demoBlueprint', module: '@aether/world-builder (demo.ts)' },
      { name: 'buildPresetBlueprint', module: '@aether/world-builder (presets.ts)' },
      { name: 'planFromRequirement', module: '@aether/world-builder (planner.ts)' },
      { name: 'parseBlueprint', module: '@aether/world-builder (blueprint.ts)' },
    ],
  },
  buildExport: {
    targets: [targetMatch[1]!, targetMatch[2]!],
    buildStates,
    pipelineStages: ['preflight', 'license-gate', 'quality-gate', 'qa-disposition', 'staging', 'verify', 'publish'],
    exportDisposition: {
      policyVersion: EXPORT_POLICY_VERSION,
      rulesVersion: EXPORT_RULES_VERSION,
      rules: EXPORT_DISPOSITION_RULES.map((r) => ({ id: r.id, severity: r.severity, disposition: r.disposition, core: r.core, category: r.category })),
      notes: 'Severity and export disposition are separate. The qa-disposition stage re-validates at export time (fresh QA bound to sceneRevision + object versions + rules version + report hash); stale reports are rejected and recomputed. Core blocks (license/security/structure/compile/resource/M36-mandatory) cannot be waived; non-core waivers record operator/reason/rule/time and are audited into the manifest (qaDisposition) and qa-disposition.json.',
    },
    functions: [
      { name: 'buildProject', module: '@aether/build-export (pipeline.ts)' },
      { name: 'computeBuildDisposition', module: '@aether/build-export (pipeline.ts)' },
      { name: 'computeExportDisposition', module: '@aether/engine-core (export-disposition.ts)' },
      { name: 'verifyManifest', module: '@aether/build-export (manifest.ts)' },
      { name: 'allocateOutputDir', module: '@aether/build-export (outdir.ts)' },
      { name: 'convertToForgeax', module: '@aether/build-export (forgeax.ts)' },
      { name: 'compareBehavior', module: '@aether/build-export (behavior.ts)' },
    ],
  },
  plugins: {
    sdkVersion: SDK_VERSION,
    protocolVersion: PLUGIN_PROTOCOL_VERSION,
    permissions: PERMISSION_CATALOG.map((p) => ({ id: p.id, risk: p.risk, title: p.title, description: p.description })),
    apiMethods: Object.entries(PLUGIN_API_METHODS).map(([method, s]) => ({ method, permission: s.permission, description: s.description })),
    errorCodes: Object.values(PLUGIN_ERR),
    lifecycleStates: ['installed', 'loading', 'loaded', 'active', 'inactive', 'error', 'blocked'],
    samples: ['scatter-tool', 'scatter-tool-v2', 'math-plus'].map((dir) => {
      const m = JSON.parse(read(`packages/plugin-host/samples/${dir}/manifest.json`)) as { id: string; version: string };
      try { parseManifest(m); } catch (e) { fail(`sample ${dir} manifest invalid: ${e instanceof Error ? e.message : String(e)}`); }
      return { dir, id: m.id, version: m.version };
    }),
    functions: ['parseManifest', 'checkCompatibility', 'definePlugin'].filter((n) => {
      mustFn(n, { parseManifest, checkCompatibility, definePlugin }[n]);
      return true;
    }),
    notes: 'Local plugins only (no marketplace/hosting/auto-update). Sandboxed child processes behind a default-deny capability gate; scene writes go through M0 as actor plugin:<id>; assets pass M16 (+M36 for models); script nodes obey M14 badges; previews run in M15 isolation; diagnostics are M13 read-only.',
  },
  multiplayer: {
    protocolVersion: MP_PROTOCOL_VERSION,
    tickRate: SIM_TICK_RATE,
    errorCodes: Object.values(MP_ERR),
    roles: Object.keys(ROLE_CAPABILITIES),
    roleCapabilities: ROLE_CAPABILITIES,
    intentKinds: ['move', 'interact', 'edit', 'rpc'],
    transports: ['tcp (length-prefixed JSON)', 'websocket (RFC6455)', 'in-process fault shim (simulated, tests only)'],
    envVars: ['AETHER_MP_AUTOSTART', 'AETHER_MP_TCP_PORT', 'AETHER_MP_WS_PORT', 'AETHER_MP_HOST', 'AETHER_MP_HOST_PLAYER'],
    classes: {
      MultiplayerServer: protoSurface(MultiplayerServer),
      MultiplayerClient: protoSurface(MultiplayerClient),
      SessionManager: protoSurface(SessionManager),
      AuthoritativeSim: protoSurface(AuthoritativeSim),
    },
    functions: [
      { name: 'parseClientMessage', module: '@aether/multiplayer (protocol.ts)' },
      { name: 'listenTcp', module: '@aether/multiplayer (tcp-transport.ts)' },
      { name: 'listenWs', module: '@aether/multiplayer (ws-transport.ts)' },
      { name: 'connectTcp', module: '@aether/multiplayer (tcp-transport.ts)' },
      { name: 'connectWs', module: '@aether/multiplayer (ws-transport.ts)' },
      { name: 'createInProcessPair', module: '@aether/multiplayer (transport.ts, simulated)' },
    ],
    notes: 'Authoritative model: clients submit intents; the Core Host validates and commits scene changes only as M0 commands (clients never write scene state directly). Session tokens are hashed at rest; intents carry seq + idempotency keys with anti-replay and bounded reorder; revocation blocks writes at session and M0 layers immediately. Scope: localhost/LAN. Internet NAT traversal and TLS termination are out of scope. Exported static web builds cannot host (browsers cannot listen); hosting requires a running Core Host, browser players join over WebSocket.',
  },
  visualNovel: {
    formatVersion: VN_FORMAT_VERSION,
    caps: VN_CAPS,
    classes: { VnRuntime: protoSurface(VnRuntime) },
    functions: ['validateStory', 'evalCondition'].filter((n) => {
      mustFn(n, { validateStory, evalCondition }[n]);
      return true;
    }),
    playerEntry: 'player build with ?vn=<storyId> (static files under vn/<storyId>/story.json + locales + art + voice)',
    sample: 'samples/vn-letters-of-the-tide (Letters of the Tide, 16 scenes, 2 endings, zh/en)',
    notes: 'Story format v1: JSON scenes with backgrounds, sprite placements (left/center/right, expression swap, layered base/face/dress characters with blink), lines (speaker, textKey, per-locale voice refs, labels, conditional when/else lines, quake/flash/SE), choices with flag conditions/effects and optional per-locale image buttons, jumps and call/return to scene:label targets, endings, CG unlocks, macros with parameter substitution, transitions (crossfade/universal rule-image/scroll/mosaic), sprite motion and filters, weather particles, movie layers, clickable regions, BGM crossfades and file-track loop points. Validator rejects dangling targets/labels, duplicate ids and dead ends with located issues; unknown fields are preserved. Runtime is deterministic: backlog ring (cap 500) recording chosen options, skip off/read/all (read-set snapshot semantics, persisted read tracking), save snapshots carry a SHA-256 integrity hash over canonical JSON and restore flags exactly including mid-choice saves. Flag conditions mirror the visual-scripting comparison truth table with strict-type equality. Player VN mode: title screen, separate name window, typewriter dialogue with ruby/inline effects, choices (click/touch/keys 1-9), voice-aware auto mode, Ctrl-hold skip stopping at choices, wheel backlog with voice replay, 12 save slots with thumbnails + quick save/load, persistent system variables, CG gallery with fullscreen view and scene recollection, hide-UI, config (text speed, auto delay, skip-unread, BGM/SE/Voice volumes, window opacity, fullscreen, zh/en runtime switching), voice playback, procedural WebAudio BGM (labeled in settings; not recorded music). Editor VN panel edits scenes/lines/choices with live validation, an embedded runtime preview, and a platform choice (HTML/Windows/Android) wired to tools/vn-export.mts, which builds governed packages through the build path with the license gate enforced: web (static server and file:// both E2E-verified), windows portable (structure-verified, real run NOT VERIFIED), android WebView wrapper project (APK build NOT VERIFIED without an Android SDK). Limits: sprite alpha comes from white-background flood-fill extraction (tools/vn-sprite-alpha.py) — sprites must be generated on plain white backgrounds; sample voices are local espeak-ng TTS (robotic, honestly labeled); no Live2D/skeletal rigs; one story per package in format v1; sample art is license-unverified and quarantined (non-commercial sample). Kirikiri2 parity mapping: docs/VN_KIRIKIRI_PARITY.md.',
  },
  rpg: {
    errorCodes: Object.values(RPG_ERR),
    saveFormatVersion: 1,
    statKeys: ['maxHp', 'maxMp', 'atk', 'def', 'mag', 'spd', 'luk'],
    equipSlots: ['weapon', 'armor', 'accessory'],
    instanceLocations: ['inventory', 'equipment', 'storage', 'shop', 'ground'],
    instanceStatuses: ['active', 'consumed', 'sold', 'destroyed', 'merged'],
    questStatuses: ['notAccepted', 'active', 'readyToTurnIn', 'turnedIn'],
    questObjectiveKinds: ['kill', 'collect', 'talk', 'reach'],
    battlePhases: ['active', 'victory', 'defeat', 'fled'],
    enemyAiPolicies: ['aggressive', 'cautious', 'support'],
    sample: 'samples/g1-rpg/play (Ember Village, village+field) and samples/g1-rpg/reuse (Frost Harbor)',
    notes: 'Data-driven RPG core in engine-core (rpg.ts): definitions (classes/items/skills/enemies/quests/shops/dialogues) separated from item instances in one registry with unique instanceIds, single ownership-transfer settlement path, terminal audit records, deterministic ledger (quest rewards qr-<seq>, battle rewards bs-<seq>), pure deriveStats (base+growth -> equipment flat -> equipment pct -> status pct -> clamps; final stats never stored). 25 rpg.* M0 commands, idempotent by commandId; rejected commands leave the state hash unchanged. Turn-based battle: mulberry32 RNG state stored in the RpgBattle component, turn-atomic save points, settlement separate and idempotent (crash between victory and settlement recovers to exactly one settlement). @aether/rpg: dialogue runner (conditions/effects map to rpg.* commands; NPC AI proposes intents only), enemy/NPC AI policies, save slice format 1 with SHA-256 integrity, pure view models. Runtime RpgSession over an in-process executor reuses the G2 2D pipeline and G3 frame animation; GameRuntime save/load embeds the RPG slice all-or-nothing; scene-switch carry refuses incompatible state or in-progress battles. Player RPG UI + settings.autoBot=rpg data-driven bot; editor RpgPanel authors through M0. Limits: single party leader authors battles; no real-time combat/grid tactics/crafting; GPU performance NOT VERIFIED (SwiftShader baselines in docs/evidence/g1/).',
  },
  cards: {
    errorCodes: Object.values(CARDS_ERR),
    saveFormatVersion: 1,
    zones: ['deck', 'hand', 'board', 'discard', 'exile'],
    effectKinds: ['damage', 'heal', 'draw', 'buff', 'summon', 'destroy', 'gainScore', 'gainResource'],
    effectTargets: ['none', 'chosen', 'enemyHero', 'ownHero', 'selfMinion', 'allEnemyMinions', 'allOwnMinions', 'allMinions', 'randomEnemyMinion', 'randomMinion'],
    keywords: ['taunt', 'charge'],
    winConditions: ['heroHealth', 'score'],
    viewerKinds: ['player', 'spectator', 'admin'],
    maxEffectSteps: 32,
    maxEffectsPerCard: 8,
    sample: 'samples/g4-cards/play (Ember Duel) and samples/g4-cards/reuse (Gem Collector)',
    notes: 'Data-driven card/board core in engine-core (cards.ts): card definitions separated from match instances in one registry with unique instanceIds and a single zone authority (deck/hand/board/discard/exile order arrays validated against the registry on load); all zone changes via one transfer path; destroyed tokens cease to exist in exile with audit records. 7 cards.* M0 commands, idempotent by commandId; rejected commands leave the state hash unchanged. Effect settlement is explicit: definition order, deaths after each effect, NO triggered abilities/response windows/chains/nesting in this version; 32-step settlement budget on a clone so failed settlements never partially commit. Deterministic mulberry32 RNG inside match state (snapshots/WAL/saves restore the exact future sequence); shuffles only inside startMatch/mulligan with shuffleSeq transaction ids; replayMatch reproduces the final matchHash. Visibility projections (player/spectator/admin) are the only consumer view: opponent hand count-only, decks count-only, no seed/RNG outside admin. @aether/cards: projection-only AI (legalActionsFromProjection verified equal to core enumeration; hidden-hand swap cannot change its decision), view models, integrity-hashed save slice. Runtime CardsSession over an in-process executor; player cards UI + settings.autoBot=cards bot; editor CardsPanel authors through M0 with per-seat projection preview. Maturity: single-player rules runtime verified (CARD-01..16); local AI matches respect projection isolation; LAN-host competitive integration evidence AC-T25 (full Ember Duel under the G13 gate: server-entropy seed, forged/replayed intents rejected with zero state change, projection leak scans clean); public-internet competitive play NOT VERIFIED (TD-047). Limits: 2 players only; no copy/transform effects; GPU performance NOT VERIFIED (SwiftShader baselines in docs/evidence/g4/).',
  },
  racing: {
    errorCodes: [...Object.values(RACING_ERR), ...Object.values(RACING_SAVE_ERR), ...Object.values(RACING_RESTORE_ERR)],
    saveFormatVersion: 1,
    tuningFields: TUNING_FIELDS,
    tuningBounds: TUNING_BOUNDS,
    racePhases: ['countdown', 'running', 'paused', 'finished'],
    raceEventKinds: RACE_EVENT_KINDS,
    maxRaceEvents: MAX_RACE_EVENTS,
    fixedStepsPerSecond: 60,
    checkpointSemantics: 'ordered: checkpoints[0] is start/finish; a racer must pass 1..n-1 in order, then 0, to complete a lap; out-of-order passes reject with RACING_CHECKPOINT_OUT_OF_ORDER and leave state unchanged',
    sample: 'samples/g5-racing/play (Harbor Loop) and samples/g5-racing/reuse (Dune Sprint)',
    notes: 'Data-driven racing core in engine-core (racing.ts): RacingDatabase (tracks with ordered checkpoints, vehicles with bounded VehicleTuning enforced by TUNING_BOUNDS, rules) in settings.racing; race state machine (countdown/running/paused/finished) with append-only lap times, event-driven step-addressed clock (*At ops advance the core clock to atStep inside each command; RACING_STEP_REGRESSION refuses backwards time), forged-state deep validation on load (validateRaceState recomputes lap arithmetic and settlement ordering). 7 racing.* M0 commands, idempotent by commandId; rejected commands leave the state hash unchanged. Physics: Rapier raycast four-wheel vehicle (@aether/physics RaycastVehicle) driven by tuning in fixed 1/60 steps; aerodynamic drag is a vehicle-model constant (quadratic, mass-scaled), not a tuning field. Runtime RacingSession reports checkpoint triggers edge-triggered as racing.checkpointPass commands; core rejections are recorded, never swallowed; falls (y<-5) and sustained flip/beached states (90 steps) auto-respawn at the last passed checkpoint. Determinism: same scene + same input log (inputs + recorded controls) reproduces raceHash and per-vehicle hashes (RacingSession.replay); snapshot restore installs the Rapier world snapshot captured with the snapshot (bodies/colliders/contact graph/solver state) and rebinds vehicle controllers to the restored bodies, so a restored run continues bit-identically to an uninterrupted run with the same subsequent inputs (TD-044(4) continuity verification: both tracks, two snapshot points each, open-loop and closed-loop — authoritative outcomes verbatim identical, zero float deviation; evidence docs/evidence/g5/continuity.json). Snapshots without physics bytes (legacy saves, deliberately edited snapshots) restore via the named legacy-rebuild mode (fresh world + teleports, session.lastRestoreMode) without a continuity guarantee; snapshots whose declared vehicle states disagree with their physics bytes are refused by name (RACING_RESTORE_VEHICLE_STATE_MISMATCH). @aether/racing: pure-pursuit AI driver whose only input is its own AiView (own vehicle state + own progress + public track; rival state cannot change its output), HUD view model (buildRacingView), integrity-hashed save slice (SHA-256 + deep validation, named RACING_SAVE_* refusals). Player racing HUD renders only racingView(); settings.autoBot=racing drives the human racer with its AI driver. Editor RacingPanel authors tracks/vehicles/rules and RacingEntry rows through M0 only (numeric editing; no visual drag editing of track geometry). Maturity: single-player racing runtime VERIFIED (RACE-01..16); local AI opponents VERIFIED (AiView isolation); editor authoring VERIFIED (M0 revision evidence); player HUD + exported-player playthrough VERIFIED under SwiftShader; LAN-host competitive integration evidence AC-T26 (full Harbor Loop under the G13 gate: forged finish/replay/amplified input rejected, standings server-derived); public-internet competitive racing NOT VERIFIED (TD-047; competitive maturity must not exceed G13 integration maturity); GPU/real-device NOT VERIFIED (SwiftShader baselines in docs/evidence/g5/). Cross-runtime raceHash equality was measured byte-identical between Node and browser SwiftShader runs of both samples; that measurement does not extend to a claim of byte-identical determinism on other CPUs/engines (not established). Unsupported/not implemented: tire wear, vehicle damage, nitro/items, dynamic weather, replay spectator cameras, same-screen multiplayer, visual drag editing of tracks. Sample vehicles/tracks are procedural low-poly, not 3A assets.',
  },
  rts: {
    errorCodes: [...Object.values(RTS_ERR), ...Object.values(RTS_SAVE_ERR)],
    saveFormatVersion: 1,
    caps: {
      maxMapDim: MAX_RTS_MAP_DIM,
      maxTowerDefs: MAX_RTS_TOWER_DEFS,
      maxEnemyDefs: MAX_RTS_ENEMY_DEFS,
      maxWaves: MAX_RTS_WAVES,
      maxGroupsPerWave: MAX_RTS_GROUPS_PER_WAVE,
      maxCountPerGroup: MAX_RTS_COUNT_PER_GROUP,
      maxTowerLevels: MAX_RTS_TOWER_LEVELS,
    },
    matchPhases: ['build', 'wave', 'paused', 'won', 'lost'],
    enemyLifecycles: ['alive', 'killed', 'leaked'],
    settlementKinds: ['build', 'sell', 'upgrade', 'kill-reward', 'wave-bonus'],
    fixedStepsPerSecond: 60,
    pathfinding: '4-direction A* in engine-core (findPath/findPathToBase) with deterministic tie-break f -> h -> cell index; no route is the named failure RTS_NO_PATH, never a fake success; building a tower that would cut any spawn off from the base rejects with RTS_PATH_WOULD_BLOCK and zero state change; pathVersion increments on build/sell and alive enemies re-path from their current cell',
    economy: 'gold moves only through settlement entries (build/sell/upgrade/kill-reward/wave-bonus) with unique settlementIds; duplicate submissions settle exactly once; ledger recomputed on load (RTS_LEDGER_MISMATCH refuses forged balances)',
    aiIsolation: RTS_AI_ISOLATION_STATEMENT,
    scaleBaseline: 'RTS-15 (1.5-shared-core VM, simulation-only): 100 alive enemies median 16.3ms CPU/step (max 30.9), 300 alive median 59.8ms CPU/step (max 85.7); dual-run matchHash equal at both tiers; step cost dominated by the M0 pipeline commit (full-state hash + delta/undo over match state), not session simulation compute; recorded baseline only — 60fps is not claimed and no 100-1000-unit pathfinding maturity is claimed',
    sample: 'samples/g8-rts/play (Ember Defense) and samples/g8-rts/reuse (Frost Line)',
    notes: 'Data-driven RTS/tower-defense core in engine-core (rts.ts): RtsDatabase (grid map with blocked/spawn/base cells, tower defs with upgrade level tables, enemy defs, wave groups, economy) on the scene RtsMatch anchor; match state machine (build/wave/paused/won/lost) with an event-driven step-addressed clock (RTS_STEP_REGRESSION refuses backwards time); instance registry is the single lifecycle authority (alive/killed/leaked, terminal states never revive); forged-state deep validation on load (validateRtsMatchState recomputes registry uniqueness, terminal consistency, ledger arithmetic, base-HP accounting). 12 rts.* M0 commands (incl. rts.sessionStep per-step batch), idempotent by commandId; rejected commands leave the state hash unchanged. Runtime RtsSession simulates in fixed 1/60 steps: spawns register through the core spawn plan, enemies advance along core routes under a longitudinal queue separation model (bounded lateral render offset never affects core progress or targeting), stuck detection (90 steps below 1e-6 progress) triggers a deterministic 30-step separation-free unstuck window with stuck/unstuck events, towers target by the core rule (max path progress in range, instance-sequence tie-break), projectiles land after travel delay, kills/leaks/wave-clears settle through M0 commands; core rejections are recorded, never swallowed. Determinism: same scene + same input log reproduces matchHash (RtsSession.replay); snapshot restore (SHA-256 canonical payload + matchHash check + deep validation before executor swap) continues bit-identically to an uninterrupted run (verified mid-wave on both samples). @aether/rts: HUD view model (buildRtsHudView) with core-verdict placement previews (previewTowerPlacement), integrity-hashed save slice (SHA-256 + deep validation, named RTS_SAVE_* refusals incl. rehashed forgeries), deterministic data-driven autoBot (runRtsAutoBot over RtsBotPlan). Player RTS HUD renders only the HUD view; settings.autoBot=rts drives the bot. Editor RtsPanel authors the database and match operations through M0 only (placement preview marks out-of-bounds/would-block/unaffordable red and blocks submit; numeric/point-select editing, no drag path editing). Maturity: single-player RTS/TD runtime VERIFIED (RTS-01..17 software path); local autoBot VERIFIED (deterministic plans win both samples via the player M0 interface); editor authoring VERIFIED (M0 revision evidence); player HUD + exported-player playthrough VERIFIED under SwiftShader; networked/competitive RTS/TD NOT VERIFIED (G13-Core + G13-Detection delivered, but no RTS competitive integration sample exists yet; G4/G5 integration evidence must not be borrowed); GPU/real-device performance baseline is SwiftShader software rendering (docs/evidence/g8/). Cross-runtime matchHash equality was measured byte-identical between Node and browser SwiftShader runs of both samples; that measurement does not extend to a claim of byte-identical determinism on other CPUs/engines (not established). Unsupported/not implemented: slow/frost effects, splash/area damage and other advanced tower effects, mass formations/formation pathfinding, fog of war, complex economies (markets/trade/tech trees), air/naval units, same-screen multiplayer, drag-based path editing. Sample art is procedural low-poly, not 3A assets.',
  },
  voxel: {
    errorCodes: [...Object.values(VOX_ERR), ...Object.values(VOXEL_SAVE_ERR), ...Object.values(VOXEL_OBJECTIVE_ERR), ...Object.values(VOXEL_BOT_ERR)],
    saveFormatVersion: 1,
    chunk: { size: CHUNK_SIZE, volume: CHUNK_VOLUME, maxWorldCoord: MAX_WORLD_COORD, maxChunkCoord: MAX_CHUNK_COORD, formatVersion: 1, keyFormat: '"cx,cy,cz"', coordinateRule: 'cx = floorDiv(x, 16) (mathematical floor; x=-1 -> cx=-1, local 15); local = x - cx*16 in [0,15]; round-trip exact' },
    objectiveKinds: ['mine', 'place', 'reach'],
    sessionDefaults: { loadRadius: 2, hysteresis: 1, maxResidentChunks: 512, loadPerStep: 16, meshBudgetMsPerStep: 8, fixedStepsPerSecond: 60, reachBlocks: 8 },
    generation: 'block at (x,y,z) is a pure function of (seed, generatorVersion, terrain params, x, y, z) via integer hash-based value noise (integer arithmetic + fixed-point interpolation); same seed+coords+version -> byte-identical chunk payload in Node and browser; unedited chunks are derived from seed and never stored',
    authority: 'single authority = VoxelWorld component (world parameters + edited chunk records with palette-compressed payload, seedFingerprint, SHA-256 checksum); runtime decoded/mesh caches are derived and disposable; tampered caches are detected on next commit and never reach executor authority; scene load deep-validates every edited record (seed/version/checksum/coordinate mismatches refused by name, load fails closed)',
    streaming: 'observer-centered loadRadius (Chebyshev, nearest-first scheduling), unload beyond loadRadius+hysteresis; meshing sliced by meshBudgetMsPerStep; budget exhaustion defers loads/meshing and never evicts or corrupts resident data or edited records; edits commit via M0 before acknowledgement so unload cannot lose a confirmed edit; SIGKILL recovers to last committed revision via WAL',
    meshing: 'face-culled meshing with cross-chunk neighbor lookup (border edits stale both sides); greedy quad merging per face plane into a procedural texture atlas (hash-manifested); merged-quad UVs span the atlas tile (stretch, not repeat — registered tradeoff); streamed unit-face set verified equal to an independent non-streamed reference meshing',
    streamingBaseline: 'VOX-14 (1.5-shared-core VM, Node simulation-only, docs/evidence/g6/perf-baseline.json): radius 2/4/6 = 125/729/2197 resident chunks, derived memory 4.97/9.37/21.44 MiB, per-chunk mesh generation mean 4.4-13.4ms across attempts (pre-decoded inputs, decode counter-verified excluded); all full-cost timing attempts CONTAMINATED under M26 load-contamination methodology (availability 0.18-0.33 vs 0.70 floor, host-pause frames 3.75-14.58% vs 0.5% budget) and retained labelled — no clean frame-time claim is made from them; functional invariants (full residency, dual-run determinism, sampled mesh equality) held on every attempt; see docs/G6_REPORT.md TD-007 section',
    sample: 'samples/g6-voxel/play (Ember Isles) and samples/g6-voxel/reuse (Frost Hollow)',
    notes: 'Data-driven voxel streaming core in engine-core (voxel.ts): VoxelWorldDatabase (uint32 seed, generatorVersion, terrain params baseHeight/amplitude/seaLevel/biomeScale, block palette with id 0 = air) on the scene VoxelWorld anchor (exactly one anchor; VOX_DUPLICATE_WORLD refuses a second); chunks are 16x16x16, edited chunks stored as canonical palette-compressed records (sorted palette + LSB-first bit-packed indices, encode->decode->encode byte-identical) with seedFingerprint + SHA-256 checksum; seed/version/coordinate mismatches and forged records are refused by name at load (VOX_SEED_MISMATCH, VOX_VERSION_UNSUPPORTED, VOX_CHECKSUM_MISMATCH, VOX_COORDINATE_OUT_OF_RANGE), and seed/generator changes with edited chunks reject VOX_WORLD_ACTIVE unless explicitly reset. 5 voxel.* M0 commands (voxel.setWorld scene.admin; voxel.setBlock/setBlocks/clearChunkEdits/sessionStep scene.edit), idempotent by commandId; rejected commands leave the state hash unchanged; sessionStep receipts each editId exactly once in the appliedEdits ledger. Runtime VoxelSession simulates in fixed 1/60 steps: streaming plan (radius + hysteresis, nearest-first), budget-sliced meshing, fly movement (no observer block collision), DDA raycast mine/place intents (reach 8 blocks, water pass-through), core rejections recorded never swallowed; snapshot/restore re-derives resident chunks from seed + edited records and reproduces the same worldHash. @aether/voxel: objective tracker (mine/place/reach, exactly-once settlement, deep-validated against the appliedEdits ledger), HUD view model (buildVoxelHudView), integrity-hashed save slice (SHA-256 + deep validation, named VOXEL_SAVE_* refusals), deterministic objective autoBot (runVoxelObjectiveBot). Player voxel HUD renders only the HUD view (position, streaming readout, palette hotbar, objectives, target panel, latched settlement); settings.autoBot=voxel drives the bot. Editor VoxelPanel authors the world database and numeric block edits through M0 only (core rejections verbatim). Maturity: single-player voxel streaming runtime VERIFIED (VOX-01..15 software path); local autoBot VERIFIED (deterministic bot settles both samples via the player intent path, cross-runtime worldHash byte-identical); editor authoring VERIFIED (M0 revision evidence); player HUD + exported-player playthrough VERIFIED under SwiftShader; networked/competitive voxel play NOT VERIFIED (G13-Core + G13-Detection delivered, but no voxel competitive integration sample exists yet); GPU/real-device performance baseline is SwiftShader software rendering (docs/evidence/g6/) and streaming timing samples on this VM are CONTAMINATED-labelled (see streamingBaseline). Cross-runtime worldHash equality was measured byte-identical between Node and browser SwiftShader runs of both samples; that measurement does not extend to a claim of byte-identical determinism on other CPUs/engines (not established). Unsupported/not implemented: fluid simulation, light propagation, redstone-like logic, block physics/gravity, entities/mobs/combat, inventory/crafting, observer block collision, texture repeat on merged quads (UV stretch), 3D brush editing, same-screen multiplayer. Sample art is procedural, not 3A assets.',
  },
  anticheat: {
    package: '@aether/anticheat (packages/anticheat); integrated into @aether/multiplayer M34 server + Core Host IPC (mpAnticheat/mpAnticheatEvidence/mpAnticheatExport/mpAnticheatConfirmBan/mpAnticheatOverturn, scene.admin) + backend routes under /multiplayer/anticheat',
    defaultRuleSetVersion: DEFAULT_RULESET.version,
    errorCodes: ['AC_ACCEL', 'AC_BANNED', 'AC_BAN_CONFIRMED', 'AC_BORDERLINE_SPEED', 'AC_DAMAGE_CLAIM', 'AC_DEGRADED', 'AC_DETERMINISTIC_BAN', 'AC_DETERMINISTIC_KICK', 'AC_EVIDENCE_HASH_MISMATCH', 'AC_EVIDENCE_ORDER_BROKEN', 'AC_EXPIRED', 'AC_FIRE_RATE', 'AC_FORGED_HIT', 'AC_HIT_MISS', 'AC_HONEYPOT_AUX', 'AC_INTEGRITY_RATE_LIMIT', 'AC_NO_PENDING_BAN', 'AC_OBSERVE', 'AC_OVERTURNED', 'AC_RATE_LIMITED', 'AC_REPLAY', 'AC_REWIND', 'AC_RISK_BAN_REVIEW', 'AC_RISK_KICK', 'AC_RISK_WARN', 'AC_RULESET_HASH_MISMATCH', 'AC_RULESET_MISSING', 'AC_SEQ_GAP', 'AC_SPEED', 'AC_TELEPORT', 'AC_UNAUTHORIZED', 'AC_UNKNOWN_WEAPON', 'AC_WARN', 'AC_ILLEGAL_ACTION', 'AC_INPUT_RANGE', 'AC_FORGED_CHECKPOINT'],
    dispositionLadder: ['observe', 'warn', 'rate-limit', 'kick', 'ban-pending-review', 'ban'],
    healthStates: ['HEALTHY', 'DEGRADED', 'DISABLED'],
    authority: 'M34 Core Host remains the sole authority (M0 scene writes + authoritative simulation); anti-cheat gates intents pre-simulation and audits outcomes post-simulation, never a second authority. Movement validated against authoritative baseline (speed/accel/teleport, borderline flagged); shots recomputed with bounded rewind (fire.maxRewindMs), fire-rate gate, geometric hit test, server-table damage only, server-derived spread. Disposition binds to player identity (name:<name> on LAN host), surviving reconnects and restarts (evidence + bans persisted beside the scene).',
    detection: 'deterministic/integrity counters, borderline-move ratio, aim snap (angle jump + hit window), aim angular-velocity p95, hit-rate z-test vs configured baseline; weighted multi-class risk (deterministic 40, aim 25, integrity 20, hitrate 15, movement 10, honeypot 5); statistical risk caps at kick; ban only via deterministic count >= deterministicBanAt or admin confirmBan of pending-review (risk >= riskBanReviewAt across >=2 classes); honeypot auxiliary only, never beyond warn alone',
    evidence: 'append-only SHA-256 hash chain; records bind ruleSetVersion+ruleSetHash, inputSeqRange, authoritativeStateHash, metrics, verdict, optional replay payload; replayEvidencePackage verifies per-record self-hashes + id monotonicity and recomputes movement/shot verdicts independently (appeal path); tamper breaks self-hash (AC_EVIDENCE_HASH_MISMATCH)',
    culling: 'per-viewer pre-send culling of frames/snapshots (hidden omitted, partial field-whitelisted), distance culling via anticheatViewRadius + game-registered entityVisibilityOf, scene-delta filtering for hidden entities; scanForLeaks deep-scans outbound payloads for forbidden ids/fields/values',
    competitiveSeed: 'generateCompetitiveSeed() from crypto.getRandomValues (uint32), fails closed without a cryptographic source; seeds/RNG state never sent to clients',
    perfBaseline: 'AC-T23 (shared VM, accepted path, load uncontrolled, order-of-magnitude only): 10k intent checks ~106ms, 10k movement checks ~12ms, cull 100x500 entities ~80ms; reject paths cost more (evidence append + disposition); GPU/real-device NOT VERIFIED',
    detectionMetrics: 'AC-T14/T15 synthetic samples: aimbot flagged 20/20; pro-player false-ban 0/20, false-kick 0/20 (sample metrics, not a claim about arbitrary real cheats)',
    notes: 'Server-side anti-cheat for M34-hosted games; NOT kernel-level, no client-machine inspection. G13-Core VERIFIED (recomputation, integrity, culling+leak scans, evidence+appeal replay, fail-closed health; AC-T01..T13/T17..T24 + M34 integration + browser AC-T27 software path). G13-Detection PARTIAL per bridge #45 (synthetic sample metrics only; not extrapolated to real players). Editor AnticheatPanel (health/rules/dispositions/evidence, confirm-ban/overturn/export, zh/en parity) exercised in browser E2E AC-T27; player notices generic (no detection details). LAN-host integration evidence: G4 cards AC-T25 (full Ember Duel under gate, forged/replayed intents zero-change rejected, 58 projection leak scans clean), G5 racing AC-T26 (full Harbor Loop under gate, forged finish/replay/amplified input rejected, server-derived standings). Public-internet deployment (TLS/NAT/matchmaking/cross-server bans/account identity), ML detection, spectator delay NOT VERIFIED (TD-047). Claims of eliminating aim assistance entirely are not made.',
  },
  rhythm: {
    errorCodes: [...Object.values(RHY_ERR), ...Object.values(RHYTHM_SAVE_ERR), ...Object.values(RHYTHM_SESSION_ERR)],
    saveFormatVersion: 1,
    lanes: { min: 1, max: 8 },
    timeModel: 'integer microseconds everywhere; charts authored in milli-beats (beatMilli = beat*1000) with milli-BPM timing segments; beat->us mapping is exact BigInt rational arithmetic with deterministic half-up rounding (Node/browser identical); stop segments add durationUs to beats strictly after the stop beat',
    judgement: 'judgeChart(chart, rules, inputs, calibrationUs, horizonUs) is a pure function: nearest unmatched down within the Good window (ties to the earlier down), inclusive windows (|delta|<=perfectUs Perfect, <=greatUs Great, <=goodUs Good), signed deltaUs (early negative, late positive), holds judge head+tail (early release = tail Miss at release, in-window release judged by |upT-endT|, held through = Perfect tail), Miss at window close, sequential combo/score/health, health<=0 fails and truncates; only finalized judgements (window closed at horizon) are returned and sessions recompute wholesale per M0 step, so incremental == one-shot == replay',
    calibration: 'judged time = raw input tUs + calibrationUs, declared at rhythm.startPlay and bounded to +-500000us; injected-offset equivalence verified (RHY-09: +40ms device lag with -40ms calibration reproduces baseline judgements verbatim, session judgement hash identical)',
    authority: 'single authority = settings.rhythm (database + play + settlements ledger); 6 rhythm.* M0 commands (setDatabase/upsertChart/deleteChart/startPlay/sessionStep/abandonPlay, scene.edit, DETERMINISTIC), idempotent by commandId; rejected commands leave the state hash unchanged; settlement exactly-once (settlementId binds chartId+playSeq+inputHash, appended once on clear/fail) and scene load recomputes judgements+settlement end to end (RHY_SETTLEMENT_FORGED/RHY_STATE_FORGED fail closed); chart forgery deep-validated zero-change (same-lane overlaps incl. hold bodies, duplicate ids, lane range, hold end<=start, timing shape, inverted windows)',
    session: 'RhythmSession: logical 5000us ticks, inputs stamped with logical time, M0 sessionStep batches at bounded cadence (due inputs / 50ms / song end — batching never changes judgements); snapshot carries world+playHash+pending scheduled inputs, restore verifies payload hash + playHash (canonical, JSON round-trip safe) + deep validation before executor swap; RhythmSession.replay reproduces the live playHash',
    music: 'procedural synth only (musicKind procedural-synth): deterministic musicSchedule (melody/bass/hat from chart notes+seed) rendered by WebAudio in the player and by renderMusicPcm offline (hash-stable); presentation layer scheduled from the logical timeline, never an input to judgement; not recorded audio, not a human performance',
    perfBaseline: 'RHY-16 (1.5-shared-core VM, Node): full-song judgeChart recompute median 0.08ms, session tick median 0.82ms; validity CONTAMINATED under M26 load methodology (shared-VM load above the 0.70 availability floor), retained labelled with raw samples in docs/evidence/g10/e2e-g10-rhythm.json — order-of-magnitude baseline only, no frame-rate claim; GPU NOT VERIFIED',
    sample: 'samples/g10-rhythm/ember-beat (Ember Beat 140->152 BPM lift) and samples/g10-rhythm/frost-waltz (Frost Waltz 90 BPM 3/4, 1.5s stop)',
    notes: 'Data-driven rhythm core in engine-core (rhythm.ts): RhythmDatabase (charts + rules) in settings.rhythm; chart = timing segments (first at beat 0, strictly increasing), stop segments, tap/hold notes on 1..8 lanes, length, difficulty, procedural-synth music seed; deep validation on every write and load. @aether/rhythm: dual samples with zero shared ids, seeded deterministic bot (jitter/missRate), HUD view model (buildRhythmView, no authoritative internals), integrity-hashed save slice (SHA-256 + database fingerprint + coherence checks, named RHY_SAVE_* refusals), procedural music schedule + PCM render. Player rhythm HUD renders only the HUD view (falling notes, judgement line, combo/score/health, early/late readout, settlement screen; D F G H J K L ; + pointer lanes; WebAudio synth scheduled from the logical timeline); settings.autoBot=rhythm drives the bot. Editor RhythmPanel authors charts (BPM/stop editing, click-to-place note grid with shift-click holds, judgement-window editing, synth preview) through M0 only (live core validation, save blocked while invalid, core rejections verbatim). Maturity: single-player rhythm runtime VERIFIED (RHY-01..16 software path); local autoBot VERIFIED (seeded bot clears both samples via the player M0 path, cross-runtime judgement hash byte-identical RHY-17); editor authoring VERIFIED (M0 revision evidence); player HUD + exported-player playthrough + manual keyboard play VERIFIED under SwiftShader; networked/competitive rhythm NOT VERIFIED (G13-Core delivered and G13-Detection PARTIAL per #45, but no rhythm competitive integration sample exists yet; G4/G5 integration evidence must not be borrowed); GPU/real-device NOT VERIFIED. Cross-runtime judgement-hash equality was measured byte-identical between Node and browser SwiftShader runs of both samples; that measurement does not extend to a claim of byte-identical determinism on other CPUs/engines (not established). Unsupported/not implemented: recorded-audio charts, networked/competitive rhythm and leaderboards, hold-body tick judgements, mine/scratch notes, intra-segment tempo ramps, same-screen multiplayer, device-measured touch latency calibration. Sample music is procedural synth, honestly labelled.',
  },
  agentIntegration: {
    protocol: 'Model Context Protocol (MCP), stdio transport',
    sdk: '@modelcontextprotocol/sdk 1.32.2 (pinned exact in packages/mcp-server/package.json)',
    server: '@aether/mcp-server (packages/mcp-server); CLI: aether mcp serve|grant|revoke|list|audit-verify',
    tools: [
      'aether_capabilities', 'aether_grant_status', 'aether_project_list', 'aether_project_create',
      'aether_scene_list', 'aether_scene_create', 'aether_scene_open', 'aether_scene_status',
      'aether_scene_snapshot', 'aether_scene_changes', 'aether_scene_command', 'aether_command_status',
      'aether_scene_transaction', 'aether_scene_undo', 'aether_scene_redo', 'aether_asset_import',
      'aether_asset_list', 'aether_qa_run', 'aether_export_build', 'aether_audit_tail',
    ],
    resources: ['aether://capabilities/manifest', 'aether://guide/index', 'aether://guide/{chapter}', 'aether://scene/{sceneId}/snapshot', 'aether://agent/grants'],
    prompts: ['build-world', 'add-gameplay', 'card-game', 'qa-pass', 'export-game'],
    commandCatalog: 'generated from this manifest by tools/generate-mcp-tools.mts (drift check: --check); 87 M0 command types with capability + required/optional params',
    permissionModel: 'default read-only; explicit owner grants (agent identity + project scope + read/edit/admin + expiry) enforced at the MCP layer AND by executor scene.edit/scene.admin caps (no second authority: executor caps decide at commit). Scene creators receive scene.edit+scene.admin on scenes they create. Export waivers are never accepted from agents. Every call and denial is hash-chain audited per agent (mcp-audit-<agent>.jsonl).',
    idempotency: 'commandId = sha256(mcp:<agent>:<scene>:<idempotencyKey>); project/scene/asset/export creation deduped by key; timeouts return explicit unknown + aether_command_status resolution',
    integrations: ['integrations/claude-code (.mcp.json + plugin manifest)', 'integrations/codex (config.toml)', 'integrations/dsh (cordis mcp-client patch)'],
    errorCodes: ['PERMISSION_DENIED', 'VALIDATION', 'NOT_FOUND', 'BACKEND_UNAVAILABLE', 'HOST_UNAVAILABLE', 'EXECUTION_REJECTED', 'TIMEOUT_UNKNOWN', 'UNSUPPORTED', 'INTERNAL'],
    envVars: ['AETHER_AGENT_ID', 'AETHER_BACKEND_URL', 'AETHER_AGENT_TOKEN', 'AETHER_AGENT_TOKEN_FILE', 'AETHER_REPO_ROOT', 'AETHER_MCP_DATA_DIR', 'AETHER_MCP_TIMEOUT_MS'],
    sample: 'Ember Duel driven end-to-end via MCP in tests/e2e-g14-mcp.mts (E1-E7)',
    notes: 'External agents (DSH/Claude Code/Codex) call Aether only through the backend project service -> Core Host -> M0 -> WAL -> ACK; the MCP server never writes scene files or the DB directly. Agent identity comes from server configuration (AETHER_AGENT_ID + per-actor backend token), never from tool parameters; agent output, resource content and asset bytes are untrusted input. There is no shell/filesystem/script tool; anything that cannot prove isolation is UNSUPPORTED. The MCP permission model governs tool-call authority — a harness process with same-OS-user shell access sits outside that boundary until the M29 sandbox; plugin process isolation (M27) is not an agent sandbox. Maturity: see verification area "agent integration (MCP)". Guide: docs/ai-authoring/21-agent-mcp.md.',
  },
  performance: {
    qualityPresets: QUALITY_PRESETS,
    evidenceClasses: ['VALID', 'CONTAMINATED', 'INVALID'],
    functions: [
      { name: 'runBenchmark', module: '@aether/perf-lab (benchmark.ts)' },
      { name: 'runFormalBenchmark', module: '@aether/perf-lab (formal-benchmark.ts)' },
    ],
    notes: 'Formal performance claims require >=3 independent-process VALID runs; contaminated samples are retained but never mixed into pass claims. M26-ACTION-02 (assertion hardening) is open: functional invariants must hold even under contamination.',
  },
  errors: Object.entries(ERR).map(([key, code]) => ({ key, code })).sort((a, b) => a.code.localeCompare(b.code)),
  packages: { dependencies: parsePackageDeps() },
  verification: {
    areas: [
      { area: 'command pipeline (transactions, WAL recovery, undo/redo, permissions)', status: 'VERIFIED', evidence: 'docs/reviews/ P0-P2 checkpoints; packages/engine-core/test/', limits: 'Windows LockFileEx path NOT VERIFIED (see platforms).' },
      { area: 'game runtime (player, NPC, quests, saves)', status: 'VERIFIED', evidence: 'packages/runtime/test/ (game, scripting, runtime suites)', limits: 'Skeletal GLTF animation NOT VERIFIED; procedural animation only.' },
      { area: 'visual scripting compiler/executor', status: 'VERIFIED', evidence: 'packages/scripting tests via runtime scripting suite; review #11 P3', limits: 'Natural-language-to-graph PARTIALLY VERIFIED (needs owner LLM credentials; never mock).' },
      { area: 'geometry diagnostics + authorized repair', status: 'VERIFIED', evidence: 'packages/engine-core/test/diagnostics.test.ts; review #11', limits: 'LLM explanation layer PARTIALLY VERIFIED; template explainer is the verified path.' },
      { area: 'QA detectors (6 classes)', status: 'VERIFIED', evidence: 'packages/engine-core/test/qa-detectors.test.ts; review #21', limits: 'Asset detector needs caller-provided assetIndex; switch-target existence needs knownSceneIds.' },
      { area: 'asset pipeline + license governance', status: 'VERIFIED', evidence: 'packages/asset-pipeline/test/, packages/asset-library/test/; review #17 P4', limits: 'Remote source adapters need network; treat downloads as untrusted until validated.' },
      { area: '3D modeling quality suite + generators', status: 'VERIFIED', evidence: 'packages/modeling/test/; review #17', limits: 'GPU performance NOT VERIFIED (SwiftShader is not real-device evidence). Auto-rigging outside verified scope.' },
      { area: 'AI generation providers (API)', status: 'PARTIALLY VERIFIED', evidence: 'packages/providers/test/; review #17', limits: 'Real provider end-to-end needs owner credentials. Agent-mediated channel verified for textures only; generated output stays quarantined until license terms verified.' },
      { area: 'world building (blueprint -> world)', status: 'VERIFIED', evidence: 'packages/world-builder/test/ incl. real playthrough; review #17', limits: 'Deterministic per blueprint+seed; terrain-aware validation may reject blueprints on steep/wet sites.' },
      { area: 'web build/export', status: 'VERIFIED', evidence: 'packages/build-export/test/; review #22 M8 PASS', limits: 'Windows portable output prepared on Linux, NOT verified on a real Windows machine.' },
      { area: 'ForgeAX conversion (standalone package)', status: 'VERIFIED', evidence: 'review #22: 5/5 gates scoped to demo world / standalone package', limits: 'ZaoHua host compatibility NOT VERIFIED. Degraded script node disclosed; 83.3% count coverage is not 100% native equivalence.' },
      { area: 'performance lab', status: 'VERIFIED', evidence: 'packages/perf-lab/test/; review #19/#21', limits: 'M26-ACTION-02 open. Large-terrain streaming retained as tracked debt.' },
      { area: 'external tools (CLI/HTTP/file/MCP channels)', status: 'PARTIALLY VERIFIED', evidence: 'packages/external-tools/test/; review #17', limits: 'Real Blender execution PARTIALLY VERIFIED. Tool products must pass staging -> quality gate -> license quarantine; no direct scene writes.' },
      { area: 'editor', status: 'VERIFIED', evidence: 'review #11 P3 (M9 editor); e2e editor suites', limits: 'Editor is a read-only mirror; Core Host holds authoritative state.' },
      { area: 'export disposition (severity/disposition separation, waivers)', status: 'VERIFIED', evidence: 'packages/engine-core/test/export-disposition.test.ts; packages/build-export FID03-B tests; tests/e2e-fid03-disposition.mts; review #23 FID-03 ruling', limits: 'Core blocks are not waivable by design. Unknown issue types default to warn, never silent allow.' },
      { area: 'multiplayer (authoritative sessions, intents, sync)', status: 'VERIFIED', evidence: 'packages/multiplayer/test/ (28 tests); tests/e2e-m34-multiplayer.mts multi-process PASS; tests/m34-stress.mts 8/16 clients; tests/e2e-m34-browser.mts panel+player PASS', limits: 'Localhost/LAN scope. NAT traversal/TLS out of scope. Gameplay collision is AABB approximation, not Rapier. Talk-quest progress is session-only. Windows multiplayer NOT real-device verified (Node net is platform-neutral; evidence is Linux).' },
      { area: 'visual novel (story format, runtime, player mode, editor panel, sample game, platform export)', status: 'VERIFIED', evidence: 'packages/visual-novel/test/ (42 tests: validator, determinism, save integrity incl. JSON round-trip, backlog choice records, flags, skip modes, labels/call-return, conditionals, macros, regions, movie blocking, mid-choice save/restore, A-vs-B divergence on the real sample); tests/e2e-vn-galgame.mts PASS (both endings zh+en, transitions, auto/skip, conditional choices, read-tracking persistence, recollection, CG fullscreen, voice decode); tests/e2e-vn-export.mts PASS (web static + file:// playthroughs, Windows/Android structure); tests/e2e-vn-editor.mts (editor VN tab + platform selector); docs/evidence/vn/', limits: 'Sprite alpha via white-background flood-fill extraction. Sample voices are local espeak-ng TTS (robotic). BGM is procedural WebAudio, not recorded music (loop points apply to file tracks). Blink is a two-frame toggle. Editor preview does not render presentation effects. Windows portable real run NOT VERIFIED; Android APK build NOT VERIFIED (no SDK in evidence environment). Sample art license-unverified, quarantined, non-commercial sample only. Real-device/GPU checks NOT VERIFIED (headless Chrome evidence).' },
      { area: 'agent integration (MCP tools/resources/prompts, grants, audit)', status: 'PARTIALLY VERIFIED', evidence: 'packages/mcp-server/test/ (23 tests: grants/audit/dedupe/catalog + SDK in-memory protocol); tests/e2e-g14-mcp.mts 64/64 (protocol, permissions incl. executor-layer revocation, idempotency/concurrency, tools, fault injection incl. host SIGKILL recovery + audit tamper detection, Ember Duel MCP test, exam-finding regressions D16-D19); DSH harness real connection verified (read + authorized write + audit); DSH independent exam 91/100 PASS, zero AI-01..18 hard failures (docs/evidence/g14/exam/judge-report.md); docs/evidence/g14/', limits: 'Codex and Claude Code real model sessions NOT VERIFIED (login wall in the build VM; config layers verified, protocol layer verified equivalently via the official SDK client) — maturity upgrades to VERIFIED only when both connect for real after owner login. Same-OS-user shell access by a harness process is outside the MCP boundary until M29. MCP-imported assets carry an unverified license record (quarantine): non-commercial export proceeds, commercial export blocked until a human records a real license. See docs/G14_REPORT.md + TD-043.' },
      { area: 'racing single-player runtime (raycast vehicle + tuning bounds, ordered checkpoints, laps, pause/respawn/settle, deterministic replay, M0 authority, M18/M28 exact restore, save integrity)', status: 'VERIFIED', evidence: 'packages/engine-core/test/racing.test.ts (61 tests); packages/physics/test/ vehicle suite (11, incl. world-snapshot bit-exact restore); packages/racing/test/ (18); packages/runtime/test/ racing session suite (12, incl. restore continuity vs uninterrupted run); tests/e2e-g5-racing.mts RACE-01..16 ALL PASS; tests/e2e-g5-continuity.mts 8/8 verbatim, zero float deviation; docs/evidence/g5/', limits: 'Software path only. Snapshot restore is bit-exact vs uninterrupted runs on the same Rapier build (world-snapshot restore; TD-044(4) continuity verification 8/8 verbatim, zero float deviation); legacy snapshots without physics bytes restore via legacy-rebuild without a continuity guarantee. Aerodynamic drag is a model constant, not a tuning field. Race event log capped at 512 (pruned count kept; WAL is the audit record).' },
      { area: 'racing AI opponents (AiView isolation, legal finishes)', status: 'VERIFIED', evidence: 'packages/racing/test/ AI isolation tests; RACE-15 (rival teleport leaves AiView and AI output byte-identical); RACE-13/14 sample settlements with AI winners; docs/evidence/g5/', limits: 'Pure-pursuit + corner braking curve with stuck reverse-out; no defensive/overtaking strategy, no rubber-banding. AI strength/human-likeness ceiling is a registered limitation (TD-044).' },
      { area: 'racing editor authoring (M0-committed database/entry edits)', status: 'VERIFIED', evidence: 'tests/e2e-g5-browser.mts editor section: panel tuning edit committed via M0 (revision 5->6), out-of-bounds tuning red-marked with save blocked and core rejection verbatim, startRace 6->7, save during active race rejected RACING_RACE_ACTIVE with revision unchanged; docs/evidence/g5/e2e-g5-browser.json', limits: 'Numeric editing only; no visual drag editing of track geometry/checkpoints. Editor authoring proves data validity through M0; playability is proven by the player runtime registration below.' },
      { area: 'racing player HUD + exported-player playthrough (SwiftShader)', status: 'VERIFIED', evidence: 'tests/e2e-g5-browser.mts 50 checks: Harbor Loop + Dune Sprint autoBot playthroughs settle legally in the exported player, HUD countdown/standings/next-checkpoint arrow asserted live, cross-runtime raceHash byte-identical to Node same-seed runs (maxLapDelta=0); docs/evidence/g5/e2e-g5-browser.json + screenshots g5-01..03', limits: 'SwiftShader software rendering only (baseline avg 74.92ms / p95 131.4ms frame, 132 draws — a baseline, not a performance pass). Cross-runtime hash equality measured Node<->browser SwiftShader; not a claim of byte-identical determinism on other CPUs/engines.' },
      { area: 'racing LAN-host competitive integration under G13 gate (AC-T26)', status: 'VERIFIED', evidence: 'tests/e2e-g13-anticheat.mts AC-T26: full Harbor Loop race under the anticheat gate (1736 steps), forged finish claim + replayed input batch + amplified input rejected, standings server-derived; docs/evidence/g13/', limits: 'LAN-host scope only (M34 Core Host). Public-internet competitive racing remains NOT VERIFIED (next area). Movement audit in the harness used the on-foot default ruleset; racing deployments raise maxSpeed in their rule set.' },
      { area: 'racing public-internet competitive (ranked maturity, public deployment)', status: 'NOT VERIFIED', evidence: 'RACE-16 asserts this explicit NOT VERIFIED registration and the absence of any unscoped competitive claim', limits: 'Public deployment (TLS/NAT/matchmaking/account identity/cross-server bans) not implemented or verified (TD-047). Competitive maturity must not exceed G13 integration maturity.' },
      { area: 'cards LAN-host competitive integration under G13 gate (AC-T25)', status: 'VERIFIED', evidence: 'tests/e2e-g13-anticheat.mts AC-T25: full Ember Duel match under the anticheat gate with server-entropy seed (58 actions), forged opponent-card play + replayed intent rejected with zero state change, 58 projection leak scans clean; docs/evidence/g13/', limits: 'LAN-host scope only. Collusion and timing side channels not separately modelled; public-internet competitive play NOT VERIFIED (TD-047).' },
      { area: 'anticheat core (server recomputation, input integrity, culling, evidence chain, fail-closed health)', status: 'VERIFIED', evidence: 'packages/anticheat/test/ (28); packages/multiplayer/test/anticheat.test.ts (7 integration); tests/e2e-g13-anticheat.mts AC-T01..T13/T17..T24 ALL PASS; tests/e2e-g13-browser.mts AC-T27 PASS; docs/evidence/g13/', limits: 'Software path on LAN host scope. Kernel-level protection not provided. Public deployment NOT VERIFIED (TD-047).' },
      { area: 'anticheat detection (anomaly scoring, graded disposition, appeal replay)', status: 'PARTIALLY VERIFIED', evidence: 'AC-T14 aimbot sample flagged 20/20; AC-T15 pro-player false-ban 0/20, false-kick 0/20; AC-T17 ladder evidence-bound; AC-T18 appeal replay reproduces verdicts', limits: 'Bridge #45 downgraded G13-Detection to PARTIAL: 20/20 synthetic aimbot detection and 0/20 false-ban/false-kick are sample-set results only and must not be extrapolated to real players (0/20 is not a zero real false-positive rate). Real-player samples, pre-registered false-positive thresholds, varied network conditions and multi-session observation are owed (TD-047 B). Statistical risk caps at kick; single-metric permanent bans forbidden; soft-lock handled statistically, never claimed eradicated.' },
      { area: 'anticheat public-internet deployment (TLS/NAT/matchmaking/account identity/cross-server bans)', status: 'NOT VERIFIED', evidence: 'No public deployment exists; TD-047 registers the gap', limits: 'LAN-host identity binding (name:<name>) only. High-concurrency and real-device performance NOT VERIFIED.' },
      { area: 'racing GPU/real-device performance and runs', status: 'NOT VERIFIED', evidence: 'All rendering evidence is SwiftShader headless Chrome on a 1.5-core VM (docs/evidence/g5/perf-baseline.json); no Windows/Android real-device run of the racing player exists', limits: 'Owner-PC/real-device run still owed, as for G1-G4. Simulation step baseline (Harbor 4 cars, mean 3.762ms/step, p95 4.817ms) is VM sim-only cost.' },
      { area: 'rts single-player runtime (grid A* + would-block rule, waves/towers, exactly-once economy settlements, registry lifecycles, pause/settle, deterministic replay, snapshot continuity, M0 authority, M18/M28 exact restore, save integrity)', status: 'VERIFIED', evidence: 'packages/engine-core/test/ rts suite; packages/rts/test/ (21: view 7, save 5, bot+samples 9); packages/runtime/test/ rts session suite; tests/e2e-g8-rts.mts RTS-01..17 ALL PASS (path legality, RTS_NO_PATH, would-block refusal, re-pathing, stuck/unstuck determinism, exactly-once settlements + ledger recompute, illegal-build refusals, forged-state refusal, wave/leak/settle idempotence, dual replay, mid-wave snapshot continuity both samples, M18/M28/SIGKILL recovery, save tamper + rehashed-forgery refusal, dual-sample autoBot wins, 100/300 scale baseline, concurrent-command serialization); docs/evidence/g8/', limits: 'Software path only. Scale baseline: 100 alive enemies median 16.3ms CPU/step, 300 alive 59.8ms CPU/step on a 1.5-core VM, dominated by the M0 pipeline commit; 60fps not claimed, no 100-1000-unit pathfinding maturity claimed. Enemy separation is a longitudinal queue model (no lateral re-routing); stuck recovery ignores separation for a bounded window. Towers are single-target only.' },
      { area: 'rts local autoBot (deterministic plans, enemy intent isolation)', status: 'VERIFIED', evidence: 'packages/rts/test/ bot+samples (9); RTS-14 Ember/Frost autoBot wins with zero shared ids; RTS-10 input-log dual replay verbatim; docs/evidence/g8/', limits: 'Data-driven build/upgrade plans only; no adaptive strategy search. Enemies only advance along core routes (intent advance-to-base) and never write economy/lifecycles.' },
      { area: 'rts editor authoring (M0-committed database and match edits)', status: 'VERIFIED', evidence: 'tests/e2e-g8-browser.mts editor section: panel build committed via M0 (revision 1->2), would-block placement refused RTS_PATH_WOULD_BLOCK by panel preview and core, database reset during active match refused RTS_MATCH_ACTIVE verbatim; docs/evidence/g8/e2e-g8-browser.json', limits: 'Numeric/point-select editing only; no drag-based path editing. Editor authoring proves data validity through M0; playability is proven by the player runtime registration below.' },
      { area: 'rts player HUD + exported-player playthrough (SwiftShader)', status: 'VERIFIED', evidence: 'tests/e2e-g8-browser.mts: Ember Defense + Frost Line autoBot playthroughs won in the exported player, HUD gold/wave/tower-menu/placement-board asserted live, cross-runtime matchHash byte-identical to Node runs (ember 5c206e6b, frost e033eae0); docs/evidence/g8/e2e-g8-browser.json + screenshots g8-01..03', limits: 'SwiftShader software rendering only (frame baseline avg 105.47ms / p95 334.9ms, 1013 draws — a baseline, not a performance pass). Cross-runtime hash equality measured Node<->browser SwiftShader; not a claim of byte-identical determinism on other CPUs/engines.' },
      { area: 'rts networked/competitive (multiplayer matches, ranked/competitive maturity)', status: 'NOT VERIFIED', evidence: 'No networked RTS implementation exists; RTS-17 asserts this explicit NOT VERIFIED registration and the absence of any positive competitive claim', limits: 'G13-Core + G13-Detection delivered (2026-12-08) but no RTS competitive integration sample exists yet; G4/G5 integration evidence must not be borrowed. M34 cooperative multiplayer regression passing does not upgrade this registration.' },
      { area: 'rts GPU/real-device performance and runs', status: 'NOT VERIFIED', evidence: 'All rendering evidence is SwiftShader headless Chrome on a 1.5-core VM (docs/evidence/g8/perf-baseline.json); no Windows/Android real-device run of the RTS player exists', limits: 'Owner-PC/real-device run still owed, as for G1-G5. Simulation step baseline (100/300 alive enemies, median 16.3/59.8ms CPU) is VM sim-only cost dominated by the M0 commit.' },
      { area: 'voxel single-player streaming runtime (seeded deterministic generation, canonical chunk codec, border-consistent meshing, budgeted load/unload, M0 authority, M18/M28 exact restore, SIGKILL recovery, save integrity)', status: 'VERIFIED', evidence: 'packages/engine-core/test/ voxel suites (71: voxel.test + voxel-commands.test); packages/voxel/test/ (21: bot/objectives/save/view); packages/runtime/test/ voxel suites (31: mesh/objectives/session incl. VOX_DUPLICATE_WORLD regression); tests/e2e-g6-voxel.mts VOX-01..15 ALL PASS, 715 assertions (coordinate round-trips incl. negatives, dual-process seed determinism, codec bit-width round-trips, border-edit cross-chunk consistency vs independent reference mesher, unload/reload byte-identity, budget-exhaustion defer-never-destroy, SIGKILL WAL recovery, named mismatch rejections, forged-chunk refusal, cache-tamper single-authority, M18/M28 exact restore, dual-dataset objective playthroughs, streaming baseline tiers, competitive registration boundary); docs/evidence/g6/', limits: 'Software path only. Streaming timing samples are CONTAMINATED on this VM under M26 methodology (availability 0.18-0.33, pause frames 3.75-14.58%; full-cost boundary steps spike by design) — retained labelled in perf-baseline.json, no clean frame-time claim made from them; functional invariants held on every attempt. TD-007 judgment and the budget-sliced profile are recorded in docs/G6_REPORT.md. Observer movement is fly controls without block collision. Merged-quad UVs stretch instead of repeat.' },
      { area: 'voxel local autoBot (deterministic objective bot, exactly-once settlement)', status: 'VERIFIED', evidence: 'packages/voxel/test/ bot+objectives; VOX-13 Ember/Frost objective playthroughs with independent tracker equality and exactly-once settlement; VOX-16 browser runs reproduce Node worldHash/settledStep/mined/placed byte-identically (ember 90850c32 step 320, frost 37772448 step 310); docs/evidence/g6/', limits: 'Objective kinds are mine/place/reach only; bot navigation is direct-to-target with reach checks, no pathfinding around terrain obstacles beyond fly movement.' },
      { area: 'voxel editor authoring (M0-committed world and block edits)', status: 'VERIFIED', evidence: 'tests/e2e-g6-browser.mts editor section: VoxelPanel renders the Ember world, panel block edit committed via M0 with revision evidence, core rejections verbatim; docs/evidence/g6/e2e-g6-browser.json + screenshots g6-05/06', limits: 'Numeric coordinate editing only; no 3D brush/paint tool. Editor authoring proves data validity through M0; playability is proven by the player runtime registration below.' },
      { area: 'voxel player HUD + exported-player playthrough (SwiftShader)', status: 'VERIFIED', evidence: 'tests/e2e-g6-browser.mts 74 checks: Ember Isles + Frost Hollow objective autoBot playthroughs settle in the exported player, HUD position/streaming/palette/objectives/target asserted live, settlement latched exactly once, cross-runtime worldHash byte-identical to Node runs; docs/evidence/g6/e2e-g6-browser.json + screenshots g6-01..04', limits: 'SwiftShader software rendering only (Ember frame baseline avg 5.98ms / p95 10.4ms at 195 resident chunks — a baseline, not a performance pass). Cross-runtime hash equality measured Node<->browser SwiftShader; not a claim of byte-identical determinism on other CPUs/engines.' },
      { area: 'voxel networked/competitive (multiplayer worlds, ranked/competitive maturity)', status: 'NOT VERIFIED', evidence: 'No networked voxel implementation exists; VOX-15 asserts this explicit NOT VERIFIED registration and the absence of any positive competitive claim', limits: 'G13-Core + G13-Detection delivered (2026-12-08) but no voxel competitive integration sample exists yet. M34 cooperative multiplayer regression passing does not upgrade this registration.' },
      { area: 'voxel GPU/real-device performance and runs', status: 'NOT VERIFIED', evidence: 'All rendering evidence is SwiftShader headless Chrome on a 1.5-core VM (docs/evidence/g6/e2e-g6-browser.json); no Windows/Android real-device run of the voxel player exists; Node streaming timing attempts are CONTAMINATED-labelled (docs/evidence/g6/perf-baseline.json)', limits: 'Owner-PC/real-device run still owed, as for G1-G5/G8. Derived-memory baseline (125/729/2197 resident chunks -> 4.97/9.37/21.44 MiB) is a VM Node measurement, not a device guarantee.' },
      { area: 'rhythm single-player runtime (chart model, deterministic logical-clock judgement, calibration, replay, exactly-once settlement, M0 authority, M18/M28 exact restore, SIGKILL recovery, save integrity)', status: 'VERIFIED', evidence: 'packages/engine-core/test/ rhythm suites (31: rhythm.test 24 + rhythm-commands.test 7); packages/rhythm/test/ (11: samples/bot/music/view/save); packages/runtime/test/rhythm-session.test.ts (6: bot clear, snapshot/restore continuation hash-identical, replay == live hash, forged-snapshot refusal); tests/e2e-g10-rhythm.mts RHY-01..16 ALL PASS (window boundaries at +-1us incl. tie-break, early/late direction, hold three-part judgement, streams + BPM lift, stop-segment shift, replay verbatim + horizon prefix-stability, settlement exactly-once + forged settlement/judgement load refusal, chart forgery zero-change, calibration equivalence, dual-sample clears, health-fail truncation, M18/M28 continuation hash-identical, SIGKILL WAL recovery, save-slice named refusals, view isolation, perf baseline); docs/evidence/g10/', limits: 'Software path only. Judgement never reads the audio clock (logical timeline only); audio is procedural synth presentation. Calibration is a declared offset verified by injected-offset equivalence, not device-measured latency. Perf baseline CONTAMINATED-labelled on this VM (RHY-16), no frame-rate claim.' },
      { area: 'rhythm local autoBot (seeded deterministic bot, cross-runtime judgement equality)', status: 'VERIFIED', evidence: 'packages/rhythm/test/ bot clears both samples (perfect-ish and sloppy jitter); RHY-06 replay == live playHash; RHY-10 dual-sample clears; RHY-17 browser runs reproduce Node judgementHash/playHash/settlementId/score/counts/grade verbatim on both samples (ember 0be21933bf8a, frost 2257f37f2c4f); docs/evidence/g10/', limits: 'Bot inputs are generated from the chart with seeded jitter; bot strength/human-likeness is not modelled. Cross-runtime equality measured Node<->browser SwiftShader; not a claim of byte-identical determinism on other CPUs/engines.' },
      { area: 'rhythm editor authoring (M0-committed chart edits)', status: 'VERIFIED', evidence: 'tests/e2e-g10-browser.mts editor section: RhythmPanel mounts with both sample charts, grid click adds a note and Save commits via M0 (revision 1->2, API state 87->88 notes at beat 0.5 lane 0), non-increasing timing draft marked invalid with save blocked; docs/evidence/g10/e2e-g10-browser.json + screenshots g10-03/04', limits: 'Half-beat grid placement (500 milli-beat steps); hold length fixed at 2 beats per placement. Editor authoring proves data validity through M0; playability is proven by the player runtime registration below.' },
      { area: 'rhythm player HUD + exported-player playthrough + manual keyboard play (SwiftShader)', status: 'VERIFIED', evidence: 'tests/e2e-g10-browser.mts RHY-17: Ember Beat + Frost Waltz autoBot playthroughs clear in the exported player with settlement latched exactly once; manual frame-rate play renders falling notes, keyboard strikes land inside the judgement window with grade/direction readout; docs/evidence/g10/e2e-g10-browser.json + screenshots g10-01/02/05/06', limits: 'SwiftShader software rendering only. WebAudio synth is presentation-only and degrades silently without an audio device; judgement is unaffected. Manual strike timing under CDP+SwiftShader carries tens-of-ms dispatch latency (trigger compensated, recorded in the E2E).' },
      { area: 'rhythm networked/competitive (multiplayer rhythm, ranked/competitive maturity)', status: 'NOT VERIFIED', evidence: 'No networked rhythm implementation exists; RHY-18 asserts this explicit NOT VERIFIED registration and the absence of any positive competitive claim', limits: 'G13-Core delivered and G13-Detection PARTIAL per bridge #45, but no rhythm competitive integration sample exists yet; G4/G5 LAN-host integration evidence must not be borrowed. Competitive maturity must not exceed G13 integration maturity.' },
      { area: 'rhythm GPU/real-device performance and runs', status: 'NOT VERIFIED', evidence: 'All rendering evidence is SwiftShader headless Chrome on a 1.5-core VM (docs/evidence/g10/e2e-g10-browser.json); no Windows/Android real-device run of the rhythm player exists; Node judgement perf baseline is CONTAMINATED-labelled (RHY-16)', limits: 'Owner-PC/real-device run still owed, as for G1-G6/G8. Judgement recompute baseline (median 0.08ms full-song) is a VM Node measurement, not a device guarantee.' },
    ],
  },
  autoVerificationHooks: [
    { hook: 'diagnoseScene', checks: 'FLOATING/BURIED/road/bridge/bounds geometry (read-only)', source: 'packages/engine-core/src/diagnostics.ts' },
    { hook: 'diagnoseQa', checks: 'collision/navigation/asset/flow/runtime/UI detectors (read-only)', source: 'packages/engine-core/src/qa-detectors.ts' },
    { hook: 'compileGraph', checks: 'graph structure, ports, types, permissions, cycles, budgets', source: 'packages/scripting/src/compiler.ts' },
    { hook: 'planBatchFix', checks: 'stale diagnosis/object, locked objects, auto-fixability before any repair transaction', source: 'packages/engine-core/src/diagnostics-fix.ts' },
    { hook: 'checkExport', checks: 'license gate for commercial/noncommercial exports + LICENSES manifest', source: 'packages/engine-core/src/export-gate.ts' },
    { hook: 'gateGlbBytes', checks: 'GLB geometry quality gate (manifold/normals/UV/self-intersection)', source: 'packages/modeling/src/quality.ts' },
    { hook: 'verifyManifest', checks: 'build manifest structure + reproducibility hash', source: 'packages/build-export/src/manifest.ts' },
    { hook: 'aether doctor', checks: 'environment/structure/dependencies/config/asset refs/licenses/test inventory (read-only)', source: 'tools/cli/src/doctor.ts' },
    { hook: 'CommandExecutor.submit', checks: 'footprint conflicts, preconditions, permissions, asset refs, validation before WAL commit', source: 'packages/engine-core/src/executor.ts' },
  ],
  counts: {
    commands: commands.length,
    components: components.length,
    scriptNodes: scriptNodes.length,
    backendRoutes: (backend.routes as unknown[]).length,
    generators: GENERATORS.length,
  },
};

// ---- schema validation (subset JSON-Schema interpreter) -------------------------
type Schema = {
  type?: string; required?: string[]; properties?: Record<string, Schema>;
  items?: Schema; enum?: unknown[]; minItems?: number; minLength?: number;
  additionalProperties?: boolean;
};
function validateAgainstSchema(value: unknown, schema: Schema, path: string, errors: string[]): void {
  if (schema.enum && !schema.enum.includes(value as never)) errors.push(`${path}: not in enum ${JSON.stringify(schema.enum)}`);
  if (schema.type) {
    const t = schema.type;
    const ok =
      t === 'object' ? typeof value === 'object' && value !== null && !Array.isArray(value)
      : t === 'array' ? Array.isArray(value)
      : t === 'string' ? typeof value === 'string'
      : t === 'number' ? typeof value === 'number' && Number.isFinite(value as number)
      : t === 'integer' ? Number.isInteger(value)
      : t === 'boolean' ? typeof value === 'boolean'
      : true;
    if (!ok) { errors.push(`${path}: expected ${t}`); return; }
  }
  if (typeof value === 'string' && schema.minLength !== undefined && value.length < schema.minLength) errors.push(`${path}: shorter than ${schema.minLength}`);
  if (Array.isArray(value)) {
    if (schema.minItems !== undefined && value.length < schema.minItems) errors.push(`${path}: fewer than ${schema.minItems} items`);
    if (schema.items) value.forEach((v, i) => validateAgainstSchema(v, schema.items!, `${path}[${i}]`, errors));
  }
  if (typeof value === 'object' && value !== null && !Array.isArray(value)) {
    const obj = value as Record<string, unknown>;
    for (const req of schema.required ?? []) if (!(req in obj)) errors.push(`${path}: missing required "${req}"`);
    if (schema.additionalProperties === false && schema.properties) {
      for (const k of Object.keys(obj)) if (!(k in schema.properties)) errors.push(`${path}: unexpected property "${k}"`);
    }
    for (const [k, sub] of Object.entries(schema.properties ?? {})) {
      if (k in obj) validateAgainstSchema(obj[k], sub, `${path}.${k}`, errors);
    }
  }
}

if (!existsSync(SCHEMA_PATH)) fail(`schema missing: ${SCHEMA_PATH} (author it first)`);
const schema = JSON.parse(readFileSync(SCHEMA_PATH, 'utf8')) as Schema;
const schemaErrors: string[] = [];
validateAgainstSchema(manifest, schema, '$', schemaErrors);
if (schemaErrors.length) fail(`manifest violates schema:\n${schemaErrors.slice(0, 30).join('\n')}`);

// ---- API reference (generated) ---------------------------------------------------
function esc(s: string): string { return s.replace(/\|/g, '\\|'); }
function table(headers: string[], rows: string[][]): string {
  return [`| ${headers.join(' | ')} |`, `| ${headers.map(() => '---').join(' | ')} |`, ...rows.map((r) => `| ${r.map(esc).join(' | ')} |`)].join('\n');
}
function buildApiReference(m: typeof manifest): string {
  const lines: string[] = [];
  lines.push('# API Reference (generated)');
  lines.push('');
  lines.push('> GENERATED by `tools/generate-capability-manifest.mts` from real registries and source. Do not edit by hand; regenerate with `./node_modules/.bin/tsx tools/generate-capability-manifest.mts`. Machine-readable form: [`capability-manifest.json`](capability-manifest.json).');
  lines.push('');
  lines.push(`Engine ${m.engine.version} · scene format v${m.engine.sceneFormatVersion} · graph format v${m.engine.graphFormatVersion} · blueprint format v${m.engine.blueprintFormatVersion} · build manifest v${m.engine.buildManifestVersion}. Counts: ${m.counts.commands} commands, ${m.counts.components} components, ${m.counts.scriptNodes} script nodes, ${m.counts.backendRoutes} backend routes.`);
  lines.push('');
  lines.push('## Platforms');
  lines.push('');
  lines.push(table(['Platform', 'State', 'Evidence / limits'], m.platforms.map((p) => [p.platform, p.state, p.evidence])));
  lines.push('');
  lines.push('## M0 commands');
  lines.push('');
  lines.push('Every command requires capability `scene.edit` unless noted, is submitted as a `CommandEnvelope` (or inside a `TransactionEnvelope`), and is undoable as one unit. Required params come from static analysis of `validate`/`apply`; optional params are read when present.');
  lines.push('');
  lines.push(table(['Command', 'Determinism', 'Required params', 'Optional params', 'Revalidate', 'Asset refs'],
    m.commands.map((c) => [`\`${c.type}\``, c.determinism, c.requiredParams.map((p) => `\`${p}\``).join(', ') || '—', c.optionalParams.map((p) => `\`${p}\``).join(', ') || '—', c.hasRevalidate ? 'yes' : 'no', c.hasAssetRefs ? 'yes' : 'no'])));
  lines.push('');
  lines.push('## Components');
  lines.push('');
  for (const c of m.components) {
    lines.push(`### \`${c.type}\``);
    lines.push('');
    lines.push(table(['Field', 'Type', 'Default', 'Range'], c.fields.map((f) => [`\`${f.name}\``, f.type, `\`${JSON.stringify(f.default)}\``, ('min' in f || 'max' in f) ? `${'min' in f ? f.min : '-inf'}..${'max' in f ? f.max : 'inf'}` : '—'])));
    lines.push('');
  }
  lines.push('## Script nodes');
  lines.push('');
  const cats = [...new Set(m.scripting.nodes.map((n) => n.category))].sort();
  for (const cat of cats) {
    lines.push(`### ${cat}`);
    lines.push('');
    lines.push(table(['Node', 'Title', 'Kind', 'Capability', 'Persistence'],
      m.scripting.nodes.filter((n) => n.category === cat).map((n) => [`\`${n.type}\``, n.title, n.kind, n.capability ? `\`${n.capability}\`` : '—', n.persistence ?? '—'])));
    lines.push('');
  }
  lines.push(`Script diagnostic codes: ${m.scripting.diagnosticCodes.map((c) => `\`${c}\``).join(', ')}.`);
  lines.push('');
  lines.push(`Durable event types (never evicted): ${m.scripting.durableEventTypes.map((c) => `\`${c}\``).join(', ')}. External intent types (cannot run inside atomic blocks): ${m.scripting.externalIntentTypes.map((c) => `\`${c}\``).join(', ')}.`);
  lines.push('');
  lines.push('## Backend routes');
  lines.push('');
  lines.push('Auth `token` = `X-Aether-Token` header required (actor via `X-Aether-Actor`, default `owner`). `public` routes expose only health/version/dev-session data.');
  lines.push('');
  lines.push(table(['Method', 'Path', 'Auth', 'Request model'],
    (m.backend.routes as { method: string; path: string; auth: string; requestModel?: string }[]).map((r) => [r.method, `\`${r.path}\``, r.auth, r.requestModel ? `\`${r.requestModel}\`` : '—'])));
  lines.push('');
  lines.push('## Backend request models');
  lines.push('');
  for (const [name, model] of Object.entries(m.backend.requestModels as Record<string, { fields: { name: string; type: string; required: boolean; default?: string }[] }>).sort()) {
    lines.push(`### \`${name}\``);
    lines.push('');
    lines.push(table(['Field', 'Type', 'Required', 'Default'], model.fields.map((f) => [`\`${f.name}\``, `\`${f.type}\``, f.required ? 'yes' : 'no', f.default ? `\`${f.default}\`` : '—'])));
    lines.push('');
  }
  lines.push('## CLI');
  lines.push('');
  lines.push(table(['Command', 'Usage', 'Exit codes'], (m.cli.commands as { name: string; usage: string; exitCodes: Record<string, string> }[]).map((c) => [`\`${c.name}\``, `\`${c.usage}\``, Object.entries(c.exitCodes).map(([k, v]) => `${k}=${v}`).join('; ')])));
  lines.push('');
  lines.push(`Doctor checks: ${m.cli.doctorChecks.map((c) => `\`${c.id}\` (${c.title})`).join(', ')}.`);
  lines.push('');
  lines.push('## Versioning');
  lines.push('');
  lines.push(`Engine ${m.versioning.engineVersion} · SDK ${m.versioning.sdkVersion}. Numbering rule ${m.versioning.versionRule.scheme}: feature update → ${m.versioning.versionRule.nextFeature} (second digit), small update → ${m.versioning.versionRule.nextPatch} (third digit). Same X.Y line: ${m.versioning.versionRule.compatibility.sameFeatureLine}; older line: ${m.versioning.versionRule.compatibility.olderFeatureLine}; newer line: ${m.versioning.versionRule.compatibility.newerFeatureLine}. Verdicts: ${m.versioning.verdicts.map((v: string) => `\`${v}\``).join(', ')}. Bump kinds: ${m.versioning.bumpKinds.map((v: string) => `\`${v}\``).join(', ')}.`);
  lines.push('');
  lines.push(table(['Format', 'Domain', 'Current', 'Readable from', 'Legacy v0 when missing'],
    (m.versioning.formats as { formatId: string; domain: string; currentVersion: number; minReadableVersion: number; legacyZeroWhenMissing: boolean }[]).map((f) => [`\`${f.formatId}\``, f.domain, `v${f.currentVersion}`, `v${f.minReadableVersion}`, f.legacyZeroWhenMissing ? 'yes' : 'no'])));
  lines.push('');
  lines.push(table(['Function', 'Module'], (m.versioning.functions as { name: string; module: string }[]).map((f) => [`\`${f.name}\``, f.module])));
  lines.push('');
  lines.push(`VersionStore methods: ${m.versioning.classes.VersionStore.methods.map((x: string) => `\`${x}\``).join(', ')}.`);
  lines.push('');
  lines.push('## Disaster recovery (backups)');
  lines.push('');
  lines.push(`Backup format v${m.backups.backupFormatVersion} · backup-store format v${m.backups.backupStoreFormatVersion}. Restore modes: ${m.backups.restoreModes.map((x: string) => `\`${x}\``).join(', ')}. Backup kinds: ${m.backups.backupKinds.map((x: string) => `\`${x}\``).join(', ')}.`);
  lines.push('');
  lines.push(`BackupStore methods: ${m.backups.classes.BackupStore.methods.map((x: string) => `\`${x}\``).join(', ')}.`);
  lines.push('');
  lines.push(m.backups.notes);
  lines.push('');
  lines.push('## Runtime classes');
  lines.push('');
  for (const [name, surf] of Object.entries(m.runtime.classes)) {
    lines.push(`### \`${name}\``);
    lines.push('');
    lines.push(`Methods: ${surf.methods.map((x) => `\`${x}\``).join(', ') || '—'}.`);
    if (surf.getters.length) lines.push(`Getters: ${surf.getters.map((x) => `\`${x}\``).join(', ')}.`);
    lines.push('');
  }
  lines.push(`Fixed step: \`FIXED_DT = ${m.runtime.fixedDt}\` (60 Hz). Runtime entity ids: player \`${m.runtime.playerEntityId}\`, camera \`${m.runtime.cameraEntityId}\`. Input actions: ${m.runtime.inputActions.map((a) => `\`${a}\``).join(', ')}. SFX names: ${m.runtime.sfxNames.map((a) => `\`${a}\``).join(', ')}. Quest objective kinds: ${m.runtime.questObjectiveKinds.map((a) => `\`${a}\``).join(', ')}. NPC modes: ${m.runtime.npcModes.map((a) => `\`${a}\``).join(', ')}. Animation states: ${m.runtime.animStates.map((a) => `\`${a}\``).join(', ')}.`);
  lines.push('');
  lines.push('## Diagnostics');
  lines.push('');
  lines.push(`Geometry types: ${m.diagnostics.m13Types.map((t) => `\`${t}\``).join(', ')}. QA classes: ${m.diagnostics.qaClasses.map((t) => `\`${t}\``).join(', ')}. QA types: ${m.diagnostics.qaTypes.map((t) => `\`${t}\``).join(', ')}. Detector ${m.diagnostics.detectorVersion}, rules ${m.diagnostics.rulesVersion}. Fix-plan reject codes: ${m.diagnostics.fixRejectCodes.map((t) => `\`${t}\``).join(', ')}.`);
  lines.push('');
  lines.push(table(['Function', 'Module', 'Writes scene'], m.diagnostics.functions.map((f) => [`\`${f.name}\``, f.module, f.writesScene ? 'yes' : 'no'])));
  lines.push('');
  lines.push('## Assets');
  lines.push('');
  lines.push(`Primitives (no asset file needed): ${m.assets.primitives.map((p) => `\`${p}\``).join(', ')}.`);
  lines.push('');
  lines.push(table(['Generator', 'Params'], m.assets.generators.map((g) => [`\`${g.id}\``, g.params.map((p) => `\`${p.name}\``).join(', ') || '—'])));
  lines.push('');
  lines.push(table(['License id', 'Name', 'Commercial use', 'Attribution'], m.assets.licenseCatalog.map((l) => [`\`${l.id}\``, l.name, l.commercialUse, l.attributionRequired ? 'required' : 'not required'])));
  lines.push('');
  lines.push(`Remote source adapters: ${m.assets.adapters.map((a) => `\`${a.id}\``).join(', ')}. Asset formats: ${m.assets.formats.map((f) => `\`${f.format}\` (${f.level})`).join(', ')}. License declaration states: ${m.assets.licenseDeclarationStates.map((s) => `\`${s}\``).join(', ')}. License menus: ${m.assets.licenseMenus.map((s) => `\`${s}\``).join(', ')}.`);
  lines.push('');
  lines.push('## World building & export');
  lines.push('');
  lines.push(`Terrain presets: ${m.worldBuilder.terrainPresets.map((p) => `\`${p}\``).join(', ')}. Blueprint POI kinds: ${m.worldBuilder.poiKinds.map((p) => `\`${p}\``).join(', ')}. Blueprint presets: ${m.worldBuilder.presets.map((p) => `\`${p.id}\``).join(', ')}. Build targets: ${m.buildExport.targets.map((t) => `\`${t}\``).join(', ')}. Build states: ${m.buildExport.buildStates.map((s) => `\`${s}\``).join(', ')}. Pipeline stages: ${m.buildExport.pipelineStages.map((s) => `\`${s}\``).join(' → ')}.`);
  lines.push('');
  lines.push('## Error codes');
  lines.push('');
  lines.push(table(['Code', 'Constant'], m.errors.map((e) => [`\`${e.code}\``, `\`ERR.${e.key}\``])));
  lines.push('');
  lines.push('## Verification status');
  lines.push('');
  lines.push(table(['Area', 'Status', 'Limits'], m.verification.areas.map((a) => [a.area, a.status, a.limits])));
  lines.push('');
  return lines.join('\n');
}

const manifestJson = `${JSON.stringify(manifest, null, 2)}\n`;
const apiRef = buildApiReference(manifest);

if (process.argv.includes('--check')) {
  const curManifest = existsSync(MANIFEST_PATH) ? readFileSync(MANIFEST_PATH, 'utf8') : '';
  const curRef = existsSync(API_REF_PATH) ? readFileSync(API_REF_PATH, 'utf8') : '';
  if (curManifest !== manifestJson) fail('capability-manifest.json is stale; regenerate');
  if (curRef !== apiRef) fail('10-api-reference.md is stale; regenerate');
  console.log(`manifest check OK: ${manifest.counts.commands} commands, ${manifest.counts.components} components, ${manifest.counts.scriptNodes} nodes, ${manifest.counts.backendRoutes} routes`);
} else {
  writeFileSync(MANIFEST_PATH, manifestJson);
  writeFileSync(API_REF_PATH, apiRef);
  console.log(`wrote ${MANIFEST_PATH}`);
  console.log(`wrote ${API_REF_PATH}`);
  console.log(`counts: ${JSON.stringify(manifest.counts)}`);
}
