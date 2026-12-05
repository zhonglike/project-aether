// M27 SDK tests: semver, manifest validation (incl. malicious corpus),
// compatibility checker, permission catalog invariants.
import { describe, expect, it } from 'vitest';
import {
  PLUGIN_ERR, PluginError, checkCompatibility, parseManifest, satisfiesRange,
  validatePluginPath, validateScriptNodeDef, PERMISSION_CATALOG, PLUGIN_API_METHODS,
} from '../src/index.js';

const baseManifest = {
  format: 'aether-plugin', formatVersion: 1, id: 'demo-tool', name: 'Demo Tool',
  version: '1.2.0', sdk: '^1.0.0', entry: 'index.mjs', license: 'MIT',
  permissions: [{ id: 'scene.read' }, { id: 'scene.command', reason: 'place items' }],
};

describe('M27 semver', () => {
  it('M27-T01: exact/caret/tilde/comparator/wildcard/OR ranges', () => {
    expect(satisfiesRange('1.2.3', '1.2.3')).toBe(true);
    expect(satisfiesRange('1.2.4', '1.2.3')).toBe(false);
    expect(satisfiesRange('1.9.0', '^1.2.3')).toBe(true);
    expect(satisfiesRange('2.0.0', '^1.2.3')).toBe(false);
    expect(satisfiesRange('0.2.9', '^0.2.3')).toBe(true);
    expect(satisfiesRange('0.3.0', '^0.2.3')).toBe(false);
    expect(satisfiesRange('1.2.9', '~1.2.3')).toBe(true);
    expect(satisfiesRange('1.3.0', '~1.2.3')).toBe(false);
    expect(satisfiesRange('1.5.0', '>=1.2.0 <2.0.0')).toBe(true);
    expect(satisfiesRange('2.0.0', '>=1.2.0 <2.0.0')).toBe(false);
    expect(satisfiesRange('1.7.0', '1.x')).toBe(true);
    expect(satisfiesRange('2.0.0', '1.x')).toBe(false);
    expect(satisfiesRange('3.0.0', '^1.0.0 || ^3.0.0')).toBe(true);
    expect(satisfiesRange('1.0.0-alpha', '1.0.0')).toBe(false);
    expect(satisfiesRange('1.0.0', '*')).toBe(true);
    expect(satisfiesRange('not-a-version', '^1.0.0')).toBe(false);
    expect(satisfiesRange('1.0.0', 'garbage range!!')).toBe(false);
  });
});

describe('M27 manifest validation', () => {
  it('M27-T02: valid manifest parses, unknown fields preserved in extra', () => {
    const m = parseManifest({ ...baseManifest, futureField: { x: 1 } });
    expect(m.id).toBe('demo-tool');
    expect(m.permissions.map((p) => p.id)).toEqual(['scene.read', 'scene.command']);
    expect(m.extra['futureField']).toEqual({ x: 1 });
  });

  it('M27-T03: malicious corpus — traversal entry, absolute entry, bad id, reserved id', () => {
    for (const entry of ['../evil.mjs', 'a/../../evil.mjs', '/etc/passwd.mjs', 'C:\\evil.mjs', 'a\\b.mjs', './index.mjs', 'con.mjs', 'index.exe']) {
      expect(() => parseManifest({ ...baseManifest, entry }), entry).toThrowError(PluginError);
    }
    for (const id of ['Owner', 'a', 'owner', 'a b', '-bad', 'a'.repeat(65), 'plugin']) {
      expect(() => parseManifest({ ...baseManifest, id }), id).toThrowError(PluginError);
    }
    expect(() => validatePluginPath('ok/sub/index.mjs')).not.toThrow();
  });

  it('M27-T04: oversize manifest, unknown permission, missing license, bad ranges rejected', () => {
    const big = JSON.stringify({ ...baseManifest, description: 'x'.repeat(70 * 1024) });
    try {
      parseManifest(big);
      expect.unreachable();
    } catch (e) {
      expect((e as PluginError).code).toBe(PLUGIN_ERR.MANIFEST_TOO_LARGE);
    }
    try {
      parseManifest({ ...baseManifest, permissions: [{ id: 'scene.destroy-everything' }] });
      expect.unreachable();
    } catch (e) {
      expect((e as PluginError).code).toBe(PLUGIN_ERR.PERMISSION_UNKNOWN);
    }
    expect(() => parseManifest({ ...baseManifest, license: '' })).toThrowError(PluginError);
    expect(() => parseManifest({ ...baseManifest, version: '1.2' })).toThrowError(PluginError);
    expect(() => parseManifest({ ...baseManifest, sdk: '^^1' })).toThrowError(PluginError);
    expect(() => parseManifest({ ...baseManifest, dependencies: { 'demo-tool': '^1.0.0' } })).toThrowError(PluginError);
    expect(() => parseManifest({ ...baseManifest, dependencies: { 'other-tool': 'not-a-range!' } })).toThrowError(PluginError);
    expect(() => parseManifest({ ...baseManifest, permissions: [{ id: 'scene.read' }, { id: 'scene.read' }] })).toThrowError(PluginError);
  });

  it('M27-T05: script node defs enforce namespace + capability badge for effects', () => {
    const pure = validateScriptNodeDef(
      { type: 'plugin.demo-tool.double', category: 'math', title: 'Double', kind: 'pure', inputs: [{ name: 'a', type: 'number' }], outputs: [{ name: 'value', type: 'number' }], params: [] },
      'demo-tool',
    );
    expect(pure.type).toBe('plugin.demo-tool.double');
    expect(() => validateScriptNodeDef(
      { type: 'plugin.other.double', category: 'math', title: 'X', kind: 'pure', inputs: [], outputs: [], params: [] }, 'demo-tool',
    )).toThrowError(PluginError);
    expect(() => validateScriptNodeDef(
      { type: 'plugin.demo-tool.boom', category: 'game', title: 'Boom', kind: 'effect', inputs: [], outputs: [], params: [] }, 'demo-tool',
    )).toThrowError(PluginError);
    expect(() => validateScriptNodeDef(
      { type: 'math.add', category: 'math', title: 'Shadow', kind: 'pure', inputs: [], outputs: [], params: [] }, 'demo-tool',
    )).toThrowError(PluginError);
  });
});

describe('M27 compatibility', () => {
  it('M27-T06: SDK range mismatch is incompatible with reasons; missing host features degrade', () => {
    const m = parseManifest(baseManifest);
    expect(checkCompatibility(m).status).toBe('compatible');
    const old = parseManifest({ ...baseManifest, sdk: '^2.0.0' });
    const bad = checkCompatibility(old);
    expect(bad.status).toBe('incompatible');
    expect(bad.reasons[0]).toContain('^2.0.0');
    const withNodes = parseManifest({
      ...baseManifest,
      permissions: [{ id: 'script.nodes' }, { id: 'preview.run' }],
      scriptNodes: [{ type: 'plugin.demo-tool.double', category: 'math', title: 'D', kind: 'pure', inputs: [], outputs: [], params: [] }],
    });
    const degraded = checkCompatibility(withNodes, { sdkVersion: '1.0.0', features: { scriptNodes: false, preview: false, panels: true, assetImport: true, diagnostics: true } });
    expect(degraded.status).toBe('degraded');
    expect(degraded.disabledFeatures).toContain('scriptNodes');
    expect(degraded.disabledFeatures).toContain('preview');
  });

  it('M27-T07: every API method maps to a catalog permission (or null); catalog ids unique', () => {
    const ids = new Set(PERMISSION_CATALOG.map((p) => p.id));
    expect(ids.size).toBe(PERMISSION_CATALOG.length);
    for (const [method, def] of Object.entries(PLUGIN_API_METHODS)) {
      if (def.permission !== null) expect(ids.has(def.permission), method).toBe(true);
    }
    // No permission in the catalog grants host-internals or license-override powers.
    for (const p of PERMISSION_CATALOG) {
      expect(p.id).not.toMatch(/admin|force-undo|license|wal|host/);
    }
  });
});
