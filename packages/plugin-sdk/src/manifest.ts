// M27 plugin manifest schema + validation. Manifests are untrusted input:
// size caps, strict id/entry rules (no path traversal, no absolute paths,
// no reserved names), permission declarations restricted to the catalog,
// dependency ranges validated. Unknown fields are preserved in `extra`
// (project rule: never silently drop data) but never acted on.
import { PluginError, PLUGIN_ERR } from './errors.js';
import { isKnownPermission } from './permissions.js';
import { isValidRange, isValidSemVer } from './semver.js';
import type { PluginCommandDef, PluginPanelDescriptor, PluginScriptNodeDef } from './api.js';

export const PLUGIN_MANIFEST_FORMAT = 'aether-plugin';
export const PLUGIN_MANIFEST_FORMAT_VERSION = 1;
export const MAX_MANIFEST_BYTES = 64 * 1024;
export const MAX_PLUGIN_FILES = 200;
export const MAX_PLUGIN_FILE_BYTES = 8 * 1024 * 1024;
export const MAX_PLUGIN_TOTAL_BYTES = 32 * 1024 * 1024;

export interface PluginPermissionDeclaration {
  id: string;
  /** Author-facing justification shown in the grant UI. */
  reason?: string;
}

export interface PluginManifest {
  format: typeof PLUGIN_MANIFEST_FORMAT;
  formatVersion: number;
  id: string;
  name: string;
  version: string;
  /** SDK compatibility range, e.g. "^1.0.0". */
  sdk: string;
  /** Entry module path relative to the plugin root, e.g. "index.mjs". */
  entry: string;
  description?: string;
  author?: string;
  /** License declaration for the plugin itself (auditable; required). */
  license: string;
  permissions: PluginPermissionDeclaration[];
  dependencies?: Record<string, string>;
  optionalDependencies?: Record<string, string>;
  scriptNodes?: PluginScriptNodeDef[];
  panels?: PluginPanelDescriptor[];
  commands?: PluginCommandDef[];
  /** Unknown manifest fields, preserved verbatim. */
  extra: Record<string, unknown>;
}

const PLUGIN_ID_RE = /^[a-z][a-z0-9-]{1,63}$/;
const RESERVED_IDS = new Set(['owner', 'system', 'aether', 'host', 'admin', 'plugin', 'core', 'editor', 'player', 'backend']);
const KNOWN_FIELDS = new Set([
  'format', 'formatVersion', 'id', 'name', 'version', 'sdk', 'entry', 'description',
  'author', 'license', 'permissions', 'dependencies', 'optionalDependencies',
  'scriptNodes', 'panels', 'commands',
]);

export function isValidPluginId(id: unknown): id is string {
  return typeof id === 'string' && PLUGIN_ID_RE.test(id) && !RESERVED_IDS.has(id);
}

/**
 * Validate a relative plugin file path (entry or bundle member).
 * Rejects absolute paths, traversal, backslashes, NUL, drive letters,
 * reserved device names and empty segments.
 */
export function validatePluginPath(p: unknown): string {
  if (typeof p !== 'string' || p.length === 0 || p.length > 512) {
    throw new PluginError(PLUGIN_ERR.MANIFEST_INVALID, `invalid plugin path: ${JSON.stringify(p)}`);
  }
  if (p.includes('\0') || p.includes('\\')) {
    throw new PluginError(PLUGIN_ERR.MANIFEST_INVALID, `plugin path contains forbidden characters: ${p}`);
  }
  if (p.startsWith('/') || /^[a-zA-Z]:/.test(p)) {
    throw new PluginError(PLUGIN_ERR.MANIFEST_INVALID, `plugin path must be relative: ${p}`);
  }
  const segments = p.split('/');
  for (const seg of segments) {
    if (seg === '' || seg === '.' || seg === '..') {
      throw new PluginError(PLUGIN_ERR.MANIFEST_INVALID, `plugin path contains traversal/empty segment: ${p}`);
    }
    if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i.test(seg)) {
      throw new PluginError(PLUGIN_ERR.MANIFEST_INVALID, `plugin path uses reserved device name: ${p}`);
    }
  }
  return segments.join('/');
}

function fail(message: string): never {
  throw new PluginError(PLUGIN_ERR.MANIFEST_INVALID, message);
}

function parseDependencies(raw: unknown, field: string): Record<string, string> | undefined {
  if (raw === undefined) return undefined;
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) fail(`${field} must be an object`);
  const out: Record<string, string> = {};
  for (const [id, range] of Object.entries(raw as Record<string, unknown>)) {
    if (!isValidPluginId(id)) fail(`${field} key is not a valid plugin id: ${id}`);
    if (!isValidRange(range)) fail(`${field}.${id} is not a valid version range: ${JSON.stringify(range)}`);
    out[id] = range as string;
  }
  return out;
}

export function validateScriptNodeDef(def: unknown, pluginId: string): PluginScriptNodeDef {
  if (typeof def !== 'object' || def === null) fail('script node definition must be an object');
  const d = def as Record<string, unknown>;
  const type = d['type'];
  const prefix = `plugin.${pluginId}.`;
  if (typeof type !== 'string' || !type.startsWith(prefix) || !/^[a-z][a-z0-9-]*$/.test(type.slice(prefix.length))) {
    fail(`script node type must be ${prefix}<name>: ${JSON.stringify(type)}`);
  }
  const kind = d['kind'];
  if (kind !== 'pure' && kind !== 'effect' && kind !== 'flow') fail(`script node ${type} kind must be pure|effect|flow`);
  if (typeof d['title'] !== 'string' || d['title'].length === 0 || d['title'].length > 128) fail(`script node ${type} needs a title`);
  if (typeof d['category'] !== 'string' || d['category'].length === 0) fail(`script node ${type} needs a category`);
  const ports = (field: string): { name: string; type: string; required?: boolean; default?: unknown }[] => {
    const raw = d[field] ?? [];
    if (!Array.isArray(raw)) fail(`script node ${type} ${field} must be an array`);
    return raw.map((p) => {
      if (typeof p !== 'object' || p === null) fail(`script node ${type} ${field} entries must be objects`);
      const rec = p as Record<string, unknown>;
      if (typeof rec['name'] !== 'string' || typeof rec['type'] !== 'string') fail(`script node ${type} ${field} entries need name+type`);
      return {
        name: rec['name'], type: rec['type'],
        ...(rec['required'] === true ? { required: true } : {}),
        ...(rec['default'] !== undefined ? { default: rec['default'] } : {}),
      };
    });
  };
  const paramsRaw = d['params'] ?? [];
  if (!Array.isArray(paramsRaw)) fail(`script node ${type} params must be an array`);
  const params = paramsRaw.map((p) => {
    if (typeof p !== 'object' || p === null) fail(`script node ${type} params entries must be objects`);
    const rec = p as Record<string, unknown>;
    if (typeof rec['name'] !== 'string' || typeof rec['type'] !== 'string') fail(`script node ${type} params entries need name+type`);
    return {
      name: rec['name'], type: rec['type'],
      ...(Array.isArray(rec['options']) ? { options: rec['options'].filter((o): o is string => typeof o === 'string') } : {}),
      ...(rec['default'] !== undefined ? { default: rec['default'] } : {}),
      ...(rec['required'] === true ? { required: true } : {}),
    };
  });
  // Effect/flow nodes must carry a capability badge so graphs declare it
  // in graph.permissions and the M14 adapter can enforce it.
  if (kind !== 'pure' && (typeof d['capability'] !== 'string' || d['capability'].length === 0)) {
    fail(`script node ${type} (${kind}) must declare a capability badge`);
  }
  return {
    type: type as string,
    category: d['category'] as string,
    title: d['title'] as string,
    kind: kind as PluginScriptNodeDef['kind'],
    inputs: ports('inputs'),
    outputs: ports('outputs'),
    params,
    ...(typeof d['capability'] === 'string' ? { capability: d['capability'] } : {}),
    ...(d['persistence'] === 'transient' || d['persistence'] === 'persistent' ? { persistence: d['persistence'] } : {}),
    ...(d['external'] === true ? { external: true } : {}),
    ...(typeof d['description'] === 'string' ? { description: d['description'] } : {}),
  };
}

/** Parse + validate a manifest from raw JSON text or an already-parsed value. */
export function parseManifest(input: string | unknown): PluginManifest {
  let raw: unknown = input;
  if (typeof input === 'string') {
    if (new TextEncoder().encode(input).length > MAX_MANIFEST_BYTES) {
      throw new PluginError(PLUGIN_ERR.MANIFEST_TOO_LARGE, `manifest exceeds ${MAX_MANIFEST_BYTES} bytes`);
    }
    try { raw = JSON.parse(input); } catch { fail('manifest is not valid JSON'); }
  } else {
    const text = JSON.stringify(input) ?? '';
    if (text.length > MAX_MANIFEST_BYTES) {
      throw new PluginError(PLUGIN_ERR.MANIFEST_TOO_LARGE, `manifest exceeds ${MAX_MANIFEST_BYTES} bytes`);
    }
  }
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) fail('manifest must be a JSON object');
  const m = raw as Record<string, unknown>;
  if (m['format'] !== PLUGIN_MANIFEST_FORMAT) fail(`manifest format must be "${PLUGIN_MANIFEST_FORMAT}"`);
  if (m['formatVersion'] !== PLUGIN_MANIFEST_FORMAT_VERSION) fail(`unsupported manifest formatVersion: ${JSON.stringify(m['formatVersion'])}`);
  if (!isValidPluginId(m['id'])) fail(`invalid plugin id: ${JSON.stringify(m['id'])}`);
  const id = m['id'] as string;
  if (typeof m['name'] !== 'string' || m['name'].length === 0 || m['name'].length > 128) fail('manifest name is required (<=128 chars)');
  if (!isValidSemVer(m['version'])) fail(`manifest version is not valid semver: ${JSON.stringify(m['version'])}`);
  if (!isValidRange(m['sdk'])) fail(`manifest sdk range is invalid: ${JSON.stringify(m['sdk'])}`);
  const entry = validatePluginPath(m['entry']);
  if (!/\.(mjs|js)$/.test(entry)) fail(`manifest entry must be a .mjs/.js module: ${entry}`);
  if (typeof m['license'] !== 'string' || m['license'].length === 0 || m['license'].length > 128) {
    fail('manifest license declaration is required (auditable plugin license)');
  }
  // Permissions: declarations restricted to the catalog, no duplicates.
  const permsRaw = m['permissions'] ?? [];
  if (!Array.isArray(permsRaw)) fail('manifest permissions must be an array');
  const seenPerms = new Set<string>();
  const permissions: PluginPermissionDeclaration[] = permsRaw.map((p) => {
    const rec = typeof p === 'string' ? { id: p } : (p as Record<string, unknown>);
    if (typeof rec !== 'object' || rec === null || typeof rec['id'] !== 'string') fail('permission declarations need an id');
    const pid = rec['id'] as string;
    if (!isKnownPermission(pid)) {
      throw new PluginError(PLUGIN_ERR.PERMISSION_UNKNOWN, `unknown permission declared: ${pid}`);
    }
    if (seenPerms.has(pid)) fail(`duplicate permission declaration: ${pid}`);
    seenPerms.add(pid);
    return { id: pid, ...(typeof rec['reason'] === 'string' ? { reason: rec['reason'] } : {}) };
  });
  const dependencies = parseDependencies(m['dependencies'], 'dependencies');
  const optionalDependencies = parseDependencies(m['optionalDependencies'], 'optionalDependencies');
  if (dependencies && id in dependencies) fail('plugin cannot depend on itself');
  // Script nodes (declarative registration; still requires the script.nodes grant to take effect).
  let scriptNodes: PluginScriptNodeDef[] | undefined;
  if (m['scriptNodes'] !== undefined) {
    if (!Array.isArray(m['scriptNodes'])) fail('scriptNodes must be an array');
    scriptNodes = m['scriptNodes'].map((d) => validateScriptNodeDef(d, id));
    const types = new Set<string>();
    for (const n of scriptNodes) {
      if (types.has(n.type)) fail(`duplicate script node type: ${n.type}`);
      types.add(n.type);
    }
  }
  let panels: PluginPanelDescriptor[] | undefined;
  if (m['panels'] !== undefined) {
    if (!Array.isArray(m['panels'])) fail('panels must be an array');
    panels = m['panels'].map((p) => {
      if (typeof p !== 'object' || p === null) fail('panel descriptors must be objects');
      const rec = p as Record<string, unknown>;
      if (typeof rec['id'] !== 'string' || typeof rec['title'] !== 'string' || !Array.isArray(rec['blocks'])) {
        fail('panel descriptors need id, title and blocks');
      }
      const blocks = (rec['blocks'] as unknown[]).map((b) => {
        if (typeof b !== 'object' || b === null) fail('panel blocks must be objects');
        const br = b as Record<string, unknown>;
        if (br['kind'] === 'text' && typeof br['text'] === 'string') return { kind: 'text' as const, text: br['text'] };
        if (br['kind'] === 'command' && typeof br['command'] === 'string' && typeof br['label'] === 'string') {
          return { kind: 'command' as const, command: br['command'], label: br['label'] };
        }
        return fail(`unsupported panel block: ${JSON.stringify(b)}`);
      });
      return { id: rec['id'] as string, title: rec['title'] as string, blocks };
    });
  }
  let commands: PluginCommandDef[] | undefined;
  if (m['commands'] !== undefined) {
    if (!Array.isArray(m['commands'])) fail('commands must be an array');
    commands = m['commands'].map((c) => {
      if (typeof c !== 'object' || c === null) fail('command definitions must be objects');
      const rec = c as Record<string, unknown>;
      if (typeof rec['name'] !== 'string' || !/^[a-z][a-z0-9-]*$/.test(rec['name']) || typeof rec['title'] !== 'string') {
        fail('command definitions need a kebab-case name and a title');
      }
      return { name: rec['name'] as string, title: rec['title'] as string, ...(typeof rec['description'] === 'string' ? { description: rec['description'] } : {}) };
    });
  }
  const extra: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(m)) if (!KNOWN_FIELDS.has(k)) extra[k] = v;
  return {
    format: PLUGIN_MANIFEST_FORMAT,
    formatVersion: PLUGIN_MANIFEST_FORMAT_VERSION,
    id,
    name: m['name'] as string,
    version: m['version'] as string,
    sdk: m['sdk'] as string,
    entry,
    ...(typeof m['description'] === 'string' ? { description: m['description'] } : {}),
    ...(typeof m['author'] === 'string' ? { author: m['author'] } : {}),
    license: m['license'] as string,
    permissions,
    ...(dependencies ? { dependencies } : {}),
    ...(optionalDependencies ? { optionalDependencies } : {}),
    ...(scriptNodes ? { scriptNodes } : {}),
    ...(panels ? { panels } : {}),
    ...(commands ? { commands } : {}),
    extra,
  };
}
