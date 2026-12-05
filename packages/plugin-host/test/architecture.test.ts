// M27 architecture assertions: the permission gate is the only path from
// plugin code to engine state. These tests scan sources so a future edit
// that opens a bypass fails loudly.
import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';

const PKG = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SDK = path.resolve(PKG, '..', 'plugin-sdk');

function readAll(dir: string): { file: string; text: string }[] {
  return fs.readdirSync(dir)
    .filter((f) => f.endsWith('.ts') || f.endsWith('.mjs'))
    .map((f) => ({ file: f, text: fs.readFileSync(path.join(dir, f), 'utf8') }));
}

function stripComments(text: string): string {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
}

describe('M27 architecture assertions', () => {
  it('M27-T50: plugin-host never imports scene persistence / WAL write paths', () => {
    const files = readAll(path.join(PKG, 'src'));
    for (const { file, text } of files) {
      const code = stripComments(text);
      expect(code, file).not.toMatch(/@aether\/engine-core\/node/);
      expect(code, file).not.toMatch(/SceneStore|appendWal|writeWal|from ['"][^'"]*\/wal['"]/);
      expect(code, file).not.toMatch(/from ['"]@aether\/build-export['"]/);
    }
    // Only the store module may touch the filesystem for plugin data; the
    // sandbox only spawns; the gate/manager contain no direct fs writes.
    for (const name of ['gate.ts', 'manager.ts', 'deps.ts']) {
      const text = fs.readFileSync(path.join(PKG, 'src', name), 'utf8');
      expect(text, name).not.toMatch(/node:fs|writeFile|createWriteStream|mkdir|rename\(/);
    }
    // Scene mutation is reachable only via the SceneAuthority contract.
    const gate = fs.readFileSync(path.join(PKG, 'src', 'gate.ts'), 'utf8');
    expect(gate).toMatch(/authority\.submit\(/);
    expect(gate).toMatch(/authority\.submitTransaction\(/);
    const manager = fs.readFileSync(path.join(PKG, 'src', 'manager.ts'), 'utf8');
    expect(manager).not.toMatch(/\.submit\(|\.submitTransaction\(/);
  });

  it('M27-T51: sandbox bootstrap assets import no engine code and keep the guard first', () => {
    const bootstrap = fs.readFileSync(path.join(PKG, 'assets', 'bootstrap.mjs'), 'utf8');
    const guard = fs.readFileSync(path.join(PKG, 'assets', 'module-guard.mjs'), 'utf8');
    for (const text of [bootstrap, guard]) {
      expect(text).not.toMatch(/@aether\//);
      expect(text).not.toMatch(/packages\/(engine-core|scripting|runtime)/);
    }
    // Guard registration precedes the plugin entry import.
    const registerIdx = bootstrap.indexOf('register(pathToFileURL');
    const importIdx = bootstrap.indexOf('await import(');
    expect(registerIdx).toBeGreaterThan(0);
    expect(importIdx).toBeGreaterThan(registerIdx);
    // Allowlist contains only pure builtins; dangerous modules absent and
    // everything else is denied by default (guard throws).
    const allowedMatch = guard.match(/ALLOWED_BUILTINS\s*=\s*new Set\(\[([^\]]+)\]\)/);
    expect(allowedMatch).not.toBeNull();
    const allowed = allowedMatch![1];
    for (const mod of ['fs', 'net', 'http', 'https', 'child_process', 'worker_threads', 'vm', 'os', 'dns', 'dgram', 'inspector', 'cluster']) {
      expect(allowed).not.toContain(`'${mod}'`);
      expect(allowed).not.toContain(`'node:${mod}'`);
    }
    expect(guard).toMatch(/throw new Error/);
  });

  it('M27-T52: plugin-sdk is platform-neutral (no Node builtins, no engine deps)', () => {
    const files = readAll(path.join(SDK, 'src'));
    for (const { file, text } of files) {
      expect(text, file).not.toMatch(/from ['"]node:/);
      expect(text, file).not.toMatch(/from ['"]@aether\/(engine-core|scripting|runtime|preview|modeling|asset-library)['"]/);
    }
    const pkg = JSON.parse(fs.readFileSync(path.join(SDK, 'package.json'), 'utf8')) as { dependencies?: Record<string, string> };
    expect(Object.keys(pkg.dependencies ?? {})).toEqual([]);
  });

  it('M27-T53: permission catalog contains no authority-escalation permissions', async () => {
    const { PERMISSION_CATALOG, PLUGIN_API_METHODS } = await import('@aether/plugin-sdk');
    const ids = PERMISSION_CATALOG.map((p) => p.id);
    for (const forbidden of ['scene.admin', 'permission.grant', 'wal.write', 'host.internal', 'license.override', 'force.undo', 'scene.force-undo']) {
      expect(ids).not.toContain(forbidden);
    }
    // Every wire method maps to a catalog permission (no unguarded method).
    for (const [method, spec] of Object.entries(PLUGIN_API_METHODS)) {
      expect(spec.permission, method).not.toBeNull();
      expect(ids, method).toContain(spec.permission);
    }
    // No method name suggests raw host access.
    for (const method of Object.keys(PLUGIN_API_METHODS)) {
      expect(method).not.toMatch(/wal|host|internal|admin|grant|revoke|raw|fs|exec(?!uteScript)/i);
    }
  });

  it('M27-T54: gate is the sole SceneAuthority caller for plugin submissions', () => {
    const files = readAll(path.join(PKG, 'src'));
    // Call sites only (types.ts declares the interface, it never calls).
    const submitters = files.filter(({ text }) => /authority\.submit(Transaction)?\(/.test(text)).map(({ file }) => file);
    expect(submitters).toEqual(['gate.ts']);
    const importers = files.filter(({ text }) => /\.importAsset\(/.test(text)).map(({ file }) => file);
    expect(importers).toEqual(['gate.ts']);
    // M36 gate runs before M16 import inside the gate (source order).
    const gate = fs.readFileSync(path.join(PKG, 'src', 'gate.ts'), 'utf8');
    expect(gate.indexOf('gateModelBytes')).toBeGreaterThan(0);
    expect(gate.indexOf('gateModelBytes')).toBeLessThan(gate.indexOf('importAsset('));
  });
});
