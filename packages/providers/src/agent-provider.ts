// Agent-mediated generation provider (owner directive 2026-12-04).
//
// The engine's generation tasks can be fulfilled by a connected AI agent
// (the main Muse agent using its media tools) instead of a credential
// API. Fulfilment channel = file delivery:
//   <dir>/requests/<taskId>.json   engine -> agent (task manifest)
//   <dir>/results/<taskId>/       agent -> engine (output files)
//   <dir>/results/<taskId>/receipt.json  agent completion receipt
// The provider writes the manifest, polls for the receipt (bounded by
// the task timeout/abort signal), validates the receipt against the
// manifest (task id + prompt version hash + declared file hashes), and
// returns the bytes to the normal staging/license pipeline. The channel
// itself is fully testable offline; real fulfilment happens when the
// main agent generates media and drops the files in.
//
// License posture: outputs are real generations, but the generating
// service's content terms (Meta) are NOT verified in this project, so
// every layer is recorded unverified -> License Unverified quarantine.
// Commercial export is blocked until terms are verified; nothing here
// fabricates a license.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { ERR, GenerationError } from './types.js';
import type { GenerationOutput, GenerationProvider, GenerationRequest, ProviderContext } from './provider.js';

export interface AgentTaskManifest {
  taskId: string;
  kind: string;
  modelId: string;
  prompt: string;
  negativePrompt?: string;
  params: Record<string, string | number | boolean>;
  promptVersionHash: string;
  requestedAt: string;
  /** Where the agent must place output files + receipt.json. */
  resultDir: string;
}

export interface AgentReceipt {
  taskId: string;
  promptVersionHash: string;
  /** Agent-side generation timestamp (ISO). */
  generatedAt: string;
  /** Tool/model info as available from the generating tool. */
  toolInfo: string;
  files: { name: string; sha256: string; byteLength: number }[];
}

export function agentChannelDirs(baseDir: string): { requests: string; results: string } {
  return { requests: path.join(baseDir, 'requests'), results: path.join(baseDir, 'results') };
}

export function writeManifest(baseDir: string, manifest: AgentTaskManifest): string {
  const { requests } = agentChannelDirs(baseDir);
  fs.mkdirSync(requests, { recursive: true });
  fs.mkdirSync(manifest.resultDir, { recursive: true });
  const p = path.join(requests, `${manifest.taskId}.json`);
  const tmp = `${p}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(manifest, null, 2));
  fs.renameSync(tmp, p);
  return p;
}

/** Validate a receipt against its manifest; returns outputs or throws. */
export function collectResult(manifest: AgentTaskManifest): GenerationOutput[] {
  const receiptPath = path.join(manifest.resultDir, 'receipt.json');
  if (!fs.existsSync(receiptPath)) {
    throw new GenerationError(ERR.PROVIDER_FAILED, `agent receipt missing for task ${manifest.taskId}`);
  }
  let receipt: AgentReceipt;
  try {
    receipt = JSON.parse(fs.readFileSync(receiptPath, 'utf8')) as AgentReceipt;
  } catch {
    throw new GenerationError(ERR.OUTPUT_INVALID, 'agent receipt is not valid JSON');
  }
  if (receipt.taskId !== manifest.taskId) {
    throw new GenerationError(ERR.OUTPUT_INVALID, `receipt taskId ${receipt.taskId} does not match manifest ${manifest.taskId}`);
  }
  if (receipt.promptVersionHash !== manifest.promptVersionHash) {
    throw new GenerationError(ERR.OUTPUT_INVALID, 'receipt promptVersionHash does not match manifest (stale or mismatched fulfilment)');
  }
  if (!Array.isArray(receipt.files) || receipt.files.length === 0) {
    throw new GenerationError(ERR.OUTPUT_INVALID, 'receipt declares no output files');
  }
  const outputs: GenerationOutput[] = [];
  for (const f of receipt.files) {
    if (f.name.includes('/') || f.name.includes('\\') || f.name.includes('..')) {
      throw new GenerationError(ERR.OUTPUT_INVALID, `receipt file name unsafe: ${f.name}`);
    }
    const p = path.join(manifest.resultDir, f.name);
    if (!fs.existsSync(p)) throw new GenerationError(ERR.OUTPUT_INVALID, `receipt file missing on disk: ${f.name}`);
    const bytes = new Uint8Array(fs.readFileSync(p));
    const hash = createHash('sha256').update(bytes).digest('hex');
    if (hash !== f.sha256) throw new GenerationError(ERR.OUTPUT_INVALID, `receipt hash mismatch for ${f.name}`);
    if (bytes.length !== f.byteLength) throw new GenerationError(ERR.OUTPUT_INVALID, `receipt size mismatch for ${f.name}`);
    outputs.push({
      name: f.name,
      bytes,
      metadata: { agentGenerated: true, toolInfo: receipt.toolInfo, generatedAt: receipt.generatedAt, receiptSha256: f.sha256 },
    });
  }
  return outputs;
}

export interface AgentProviderOptions {
  baseDir: string;
  pollMs?: number;
  /** Injectable sleep for tests. */
  sleep?: (ms: number) => Promise<void>;
}

export function createAgentProvider(opts: AgentProviderOptions): GenerationProvider {
  const pollMs = opts.pollMs ?? 1000;
  const sleep = opts.sleep ?? ((ms: number) => new Promise((r) => setTimeout(r, ms)));
  return {
    id: 'muse-agent-media',
    displayName: 'Muse Agent Media (agent-mediated generation)',
    verification: 'PARTIALLY_VERIFIED',
    models: [{
      modelId: 'muse-media-image',
      displayName: 'Muse media image generation (agent tool)',
      outputTermsNote: 'Meta generated-content terms not verified in this project; output license unverified',
      outputTermsVerified: false,
    }],
    capabilities: () => [
      { kind: 'image', formats: ['webp', 'png', 'jpeg'], params: ['seed', 'size'], acceptsInputs: false, limits: 'agent-mediated file delivery; image modality only (no direct 3D tool)' },
      { kind: 'texture', formats: ['webp', 'png', 'jpeg'], params: ['seed', 'size'], acceptsInputs: false, limits: 'agent-mediated file delivery; image modality only' },
      { kind: 'material', formats: ['webp', 'png'], params: ['seed'], acceptsInputs: false, limits: 'albedo image via agent; material params recorded as metadata' },
    ],
    async generate(req: GenerationRequest, ctx: ProviderContext): Promise<GenerationOutput[]> {
      const { results } = agentChannelDirs(opts.baseDir);
      const manifest: AgentTaskManifest = {
        taskId: req.taskId,
        kind: req.kind,
        modelId: req.modelId,
        prompt: req.snapshot.prompt,
        ...(req.snapshot.negativePrompt ? { negativePrompt: req.snapshot.negativePrompt } : {}),
        params: req.snapshot.params,
        promptVersionHash: req.snapshot.versionHash,
        requestedAt: new Date().toISOString(),
        resultDir: path.join(results, req.taskId),
      };
      writeManifest(opts.baseDir, manifest);
      const receiptPath = path.join(manifest.resultDir, 'receipt.json');
      for (;;) {
        if (ctx.signal.aborted) throw new GenerationError(ERR.CANCELLED, 'agent task cancelled');
        if (fs.existsSync(receiptPath)) return collectResult(manifest);
        await sleep(pollMs);
      }
    },
  };
}
