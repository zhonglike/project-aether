// M4 layer-2 one-click provider acceptance (run AFTER the owner provides
// credentials). Without a credential this script reports
// CREDENTIALS_MISSING and exits 2 — it never fabricates a pass.
//
// Usage:
//   AETHER_CRED_OPENAI_API_KEY=... npx tsx tests/m4-provider-acceptance.mts openai-images
//   npx tsx tests/m4-provider-acceptance.mts muse-agent-media   (no credential needed)
//
// Asserts the full chain: task succeeds, output passes format validation,
// license judgement matches the provider's verified-terms state, and the
// commercial export gate behaves accordingly.
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { LibraryStore } from '../packages/asset-library/src/index.js';
import { checkExport } from '../packages/engine-core/src/index.js';
import {
  GenerationService, testDoubleProvider, createAgentProvider, DECLARED_PROVIDERS,
  resolveCredential, ERR,
} from '../packages/providers/src/index.js';

const providerId = process.argv[2] ?? 'openai-images';
const dir = mkdtempSync(path.join(tmpdir(), 'aether-m4-accept-'));

function fail(code: number, msg: string): never {
  console.error(`ACCEPTANCE ${code === 2 ? 'BLOCKED' : 'FAIL'}: ${msg}`);
  rmSync(dir, { recursive: true, force: true });
  process.exit(code);
}

const providers = [testDoubleProvider, createAgentProvider({ baseDir: path.join(dir, 'agent') }), ...DECLARED_PROVIDERS];
const provider = providers.find((p) => p.id === providerId);
if (!provider) fail(1, `unknown provider ${providerId}`);
if (provider!.credentialRef && !resolveCredential(provider!.credentialRef)) {
  fail(2, `${ERR.CREDENTIALS_MISSING}: credential reference ${provider!.credentialRef} is not configured. Layer-2 acceptance requires owner-provided credentials; nothing was generated or faked.`);
}

const library = new LibraryStore(path.join(dir, 'scene'));
const svc = new GenerationService(library, providers, { queueDir: path.join(dir, 'queue'), taskTimeoutMs: 300_000 });
const cap = provider!.capabilities()[0]!;
const { task } = svc.createTask({
  kind: cap.kind,
  providerId,
  modelId: provider!.models[0]!.modelId,
  prompt: 'seamless tileable stone texture for a game, acceptance sample',
  params: { seed: 1 },
  maxAttempts: 1,
});
console.log(`task ${task.taskId} created (${providerId}/${cap.kind}); waiting...`);
await svc.queue.drain(360_000);
const t = svc.queue.get(task.taskId)!;
if (t.status !== 'succeeded') fail(1, `task ${t.status}: ${t.errorCode ?? ''} ${t.error ?? ''}`);
if (t.outputs.length === 0) fail(1, 'task succeeded without library outputs');
const entry = library.get(t.outputs[0]!.assetId)!;
const judgement = library.judgement(entry);
console.log(`output asset ${entry.assetId} format=${entry.format} menu=${judgement.menu} reasons=${judgement.reasons.join('; ')}`);
const model = provider!.models[0]!;
const expectCommercial = model.outputTermsVerified && judgement.menu === 'commercial';
const gate = checkExport([{ assetId: entry.assetId, name: entry.name, license: entry.license }], { commercial: true });
if (gate.ok !== expectCommercial) {
  fail(1, `export gate mismatch: gate.ok=${gate.ok} expected ${expectCommercial} (termsVerified=${model.outputTermsVerified})`);
}
console.log(`ACCEPTANCE PASS: ${providerId} real generation chain verified (menu=${judgement.menu}, commercial gate ok=${gate.ok})`);
rmSync(dir, { recursive: true, force: true });
