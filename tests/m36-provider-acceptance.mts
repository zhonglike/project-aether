// M36 3D provider acceptance (run AFTER the owner provides credentials
// for a declared 3D provider such as tripo/meshy). Without a credential
// this script reports CREDENTIALS_MISSING and exits 2 — it never
// fabricates a pass. With a credential but before the layer-2 adapter is
// implemented/verified, it reports PROVIDER_NOT_IMPLEMENTED (exit 2).
//
// Usage:
//   AETHER_CRED_TRIPO_API_KEY=<redacted> npx tsx tests/m36-provider-acceptance.mts tripo
//   npx tsx tests/m36-provider-acceptance.mts aether-procedural-3d   (no credential needed)
//
// Asserts the full chain: task succeeds, output passes format validation
// AND the M36 geometry quality gate, GLB round-trips, license judgement
// matches the provider's verified-terms state, and the commercial export
// gate behaves accordingly.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { LibraryStore } from '../packages/asset-library/src/index.js';
import { checkExport } from '../packages/engine-core/src/index.js';
import { GenerationService, DECLARED_PROVIDERS, resolveCredential, ERR } from '../packages/providers/src/index.js';
import { procedural3dProvider, gateGlbBytes, readGlb, writeGlb, meshHash } from '../packages/modeling/src/index.js';

const providerId = process.argv[2] ?? 'tripo';
const dir = mkdtempSync(path.join(tmpdir(), 'aether-m36-accept-'));

function fail(code: number, msg: string): never {
  console.error(`ACCEPTANCE ${code === 2 ? 'BLOCKED' : 'FAIL'}: ${msg}`);
  rmSync(dir, { recursive: true, force: true });
  process.exit(code);
}

const providers = [procedural3dProvider, ...DECLARED_PROVIDERS];
const provider = providers.find((p) => p.id === providerId);
if (!provider) fail(1, `unknown provider ${providerId}`);
if (provider!.credentialRef && !resolveCredential(provider!.credentialRef)) {
  fail(2, `${ERR.CREDENTIALS_MISSING}: credential reference ${provider!.credentialRef} is not configured. 3D provider acceptance requires owner-provided credentials; nothing was generated or faked.`);
}

const library = new LibraryStore(path.join(dir, 'scene'));
const svc = new GenerationService(library, providers, {
  queueDir: path.join(dir, 'queue'),
  taskTimeoutMs: 300_000,
  outputGate: (kind, _name, bytes) => {
    if (kind !== 'model') return { ok: true, errors: [] };
    const g = gateGlbBytes(bytes);
    return { ok: g.ok, errors: g.errors };
  },
});
const modelId = providerId === 'aether-procedural-3d' ? 'furniture' : provider!.models[0]!.modelId;
const { task } = svc.createTask({
  kind: 'model',
  providerId,
  modelId,
  prompt: 'a wooden crate, game asset, acceptance sample',
  params: providerId === 'aether-procedural-3d' ? { variant: 'crate', seed: 1 } : { seed: 1 },
  maxAttempts: 1,
});
console.log(`task ${task.taskId} created (${providerId}/${modelId}); waiting...`);
await svc.queue.drain(360_000);
const t = svc.queue.get(task.taskId)!;
if (t.status !== 'succeeded') {
  if (t.errorCode === ERR.PROVIDER_NOT_IMPLEMENTED) {
    fail(2, `${ERR.PROVIDER_NOT_IMPLEMENTED}: adapter for ${providerId} is declared but its real integration is not implemented/verified yet. Implement per docs/M36_PROVIDER_ONBOARDING.md, then re-run.`);
  }
  fail(1, `task failed: ${t.errorCode} ${t.error}`);
}
if (t.outputs.length !== 1) fail(1, `expected 1 output, got ${t.outputs.length}`);
const entry = library.get(t.outputs[0]!.assetId)!;
console.log(`asset ${entry.assetId} menu=${t.outputs[0]!.menu} license=${entry.license.asset.licenseId}/${entry.license.asset.verification}`);

// Re-verify the stored GLB independently: quality gate + round-trip.
const stored = await (async () => {
  const { readFileSync, readdirSync, statSync } = await import('node:fs');
  const walk = (d: string): string | undefined => {
    for (const name of readdirSync(d)) {
      const p = path.join(d, name);
      if (statSync(p).isDirectory()) { const hit = walk(p); if (hit) return hit; }
      else if (name.includes(entry.contentHash)) return p;
    }
    return undefined;
  };
  const found = walk(dir);
  if (!found) fail(1, 'stored asset bytes not found');
  return new Uint8Array(readFileSync(found!));
})();
const gate = gateGlbBytes(stored);
if (!gate.ok) fail(1, `stored GLB fails quality gate: ${gate.errors.join('; ')}`);
console.log(`quality gate: pass (${gate.report!.metrics.triangles} tris, report ${gate.report!.reportHash.slice(0, 12)})`);
const { mesh: parsed } = readGlb(stored);
const roundTripped = readGlb(writeGlb(parsed)).mesh;
if (meshHash(roundTripped) !== meshHash(parsed)) fail(1, 'GLB round-trip hash mismatch');
console.log('GLB round-trip: hash stable');

// Export gate behavior must match the license judgement.
const commercial = checkExport([{ assetId: entry.assetId, license: entry.license }], { commercial: true });
const expectCommercialOk = t.outputs[0]!.menu === 'commercial';
if (commercial.ok !== expectCommercialOk) {
  fail(1, `commercial export gate mismatch: menu=${t.outputs[0]!.menu} but export ok=${commercial.ok}`);
}
console.log(`commercial export gate: ${commercial.ok ? 'passes' : 'blocked'} (consistent with menu=${t.outputs[0]!.menu})`);
console.log('ACCEPTANCE PASS');
rmSync(dir, { recursive: true, force: true });
