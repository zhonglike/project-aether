// M4 generation service: task creation -> queue -> provider -> output
// validation -> staging -> license inheritance -> Asset Library.
//
// Failure contract: any failure before a successful LibraryStore import
// leaves the published library untouched (import itself is atomic).
// Test-double and agent-mediated outputs are forced into License
// Unverified quarantine with explicit provenance.
import { randomUUID, createHash } from 'node:crypto';
import { detectFormat, validateAsset } from '@aether/asset-pipeline';
import type { LibraryStore } from '@aether/asset-library';
import { ERR, GenerationError, freezeSnapshot, type GenerationInput, type GenerationKind, type GenerationTask } from './types.js';
import { capabilityFor, modelFor, requireCredential, resolveCredential, type GenerationProvider } from './provider.js';
import { GenerationQueue } from './queue.js';
import { buildGenerationLicense, type InputProvenance } from './license.js';

export interface CreateTaskInput {
  kind: GenerationKind;
  providerId: string;
  modelId: string;
  prompt: string;
  negativePrompt?: string;
  params?: Record<string, string | number | boolean>;
  inputs?: GenerationInput[];
  idempotencyKey?: string;
  maxAttempts?: number;
}

export interface GenerationServiceOptions {
  queueDir: string;
  concurrency?: number;
  taskTimeoutMs?: number;
  env?: NodeJS.ProcessEnv;
  /** Read input asset bytes (for providers accepting inputs). */
  readAssetBytes?: (assetId: string) => Uint8Array | undefined;
  /**
   * M36 quality gate hook: runs on every output (after format validation,
   * before any library import). A failing gate rejects the whole task with
   * OUTPUT_INVALID and leaves the library untouched.
   */
  outputGate?: (kind: GenerationKind, name: string, bytes: Uint8Array) => { ok: boolean; errors: string[]; warnings?: string[]; report?: unknown };
}

export class GenerationService {
  private providers = new Map<string, GenerationProvider>();
  readonly queue: GenerationQueue;

  constructor(
    private library: LibraryStore,
    providers: GenerationProvider[],
    private opts: GenerationServiceOptions,
  ) {
    for (const p of providers) this.providers.set(p.id, p);
    this.queue = new GenerationQueue(opts.queueDir, (task, signal) => this.runTask(task, signal), {
      concurrency: opts.concurrency ?? 2,
      taskTimeoutMs: opts.taskTimeoutMs ?? 180_000,
    });
  }

  listProviders(): { id: string; displayName: string; verification: string; credentialRef?: string; credentialConfigured: boolean; models: { modelId: string; displayName: string }[]; capabilities: ReturnType<GenerationProvider['capabilities']> }[] {
    return [...this.providers.values()].map((p) => ({
      id: p.id,
      displayName: p.displayName,
      verification: p.verification,
      ...(p.credentialRef ? { credentialRef: p.credentialRef } : {}),
      credentialConfigured: p.credentialRef ? resolveCredential(p.credentialRef, this.opts.env) !== undefined : true,
      models: p.models.map((m) => ({ modelId: m.modelId, displayName: m.displayName })),
      capabilities: p.capabilities(),
    }));
  }

  createTask(input: CreateTaskInput): { task: GenerationTask; duplicate: boolean } {
    const provider = this.providers.get(input.providerId);
    if (!provider) throw new GenerationError(ERR.PROVIDER_NOT_FOUND, `provider ${input.providerId} not registered`);
    const cap = capabilityFor(provider, input.kind);
    modelFor(provider, input.modelId);
    const inputs = input.inputs ?? [];
    if (inputs.length > 0 && !cap.acceptsInputs) {
      throw new GenerationError(ERR.CAPABILITY_UNSUPPORTED, `provider ${provider.id} kind ${input.kind} does not accept input assets`);
    }
    // Input license provenance is mandatory (review #12): every input
    // must exist in the library so its license can be recorded.
    for (const inp of inputs) {
      if (!this.library.get(inp.assetId)) {
        throw new GenerationError(ERR.INPUT_LICENSE_REQUIRED, `input asset ${inp.assetId} is not in the library; its license provenance cannot be recorded`);
      }
    }
    if (!input.prompt.trim()) throw new GenerationError(ERR.OUTPUT_INVALID, 'prompt must not be empty');
    const snapshot = freezeSnapshot({
      kind: input.kind, providerId: input.providerId, modelId: input.modelId,
      prompt: input.prompt,
      ...(input.negativePrompt ? { negativePrompt: input.negativePrompt } : {}),
      ...(input.params ? { params: input.params } : {}),
    });
    const now = new Date().toISOString();
    const task: GenerationTask = {
      taskId: randomUUID(),
      idempotencyKey: input.idempotencyKey ?? randomUUID(),
      kind: input.kind,
      providerId: input.providerId,
      modelId: input.modelId,
      snapshot,
      inputs,
      status: 'queued',
      attempts: 0,
      maxAttempts: input.maxAttempts ?? 3,
      createdAt: now,
      updatedAt: now,
      outputs: [],
      testFixture: provider.verification === 'TEST_DOUBLE',
    };
    return this.queue.enqueue(task);
  }

  private async runTask(task: GenerationTask, signal: AbortSignal): Promise<void> {
    const provider = this.providers.get(task.providerId);
    if (!provider) throw new GenerationError(ERR.PROVIDER_NOT_FOUND, `provider ${task.providerId} not registered`);
    const model = modelFor(provider, task.modelId);
    // Credential gate: declared providers fail here with a clear code.
    let credential: string | undefined;
    if (provider.credentialRef) credential = requireCredential(provider, this.opts.env);

    const inputBytes = new Map<string, Uint8Array>();
    const provenance: InputProvenance[] = [];
    for (const inp of task.inputs) {
      const entry = this.library.get(inp.assetId);
      if (!entry) throw new GenerationError(ERR.INPUT_NOT_FOUND, `input asset ${inp.assetId} disappeared from library`);
      provenance.push({ assetId: inp.assetId, menu: this.library.menuOf(entry), licenseId: entry.license.asset.licenseId });
      const bytes = this.opts.readAssetBytes?.(inp.assetId);
      if (bytes) inputBytes.set(inp.assetId, bytes);
    }

    const outputs = await provider.generate(
      { taskId: task.taskId, kind: task.kind, modelId: task.modelId, snapshot: task.snapshot, inputBytes },
      { signal, ...(credential ? { credential } : {}) },
    );
    if (signal.aborted) throw new GenerationError(ERR.CANCELLED, 'cancelled after generation; outputs discarded');

    const generatedAt = new Date().toISOString();
    const forceNote = provider.verification === 'TEST_DOUBLE'
      ? 'test-double fixture output; not a real generation; never commercially usable'
      : provider.id === 'muse-agent-media'
        ? 'agent-mediated real generation; Meta generated-content terms not verified in this project'
        : undefined;

    // Pass 1: validate + quality-gate EVERY output before importing any.
    // A failure anywhere rejects the task with zero library pollution
    // (multi-output tasks are all-or-nothing at the gate).
    const prepared: { out: (typeof outputs)[number]; license: ReturnType<typeof buildGenerationLicense>; quality?: Record<string, unknown> }[] = [];
    for (const out of outputs) {
      const outputHash = createHash('sha256').update(out.bytes).digest('hex');
      if (task.kind === 'description') {
        // Description outputs are task-level text, not library file assets.
        try {
          const parsed = JSON.parse(new TextDecoder().decode(out.bytes)) as { description?: string };
          task.textOutput = parsed.description ?? new TextDecoder().decode(out.bytes);
        } catch {
          throw new GenerationError(ERR.OUTPUT_INVALID, 'description output is not valid JSON');
        }
        continue;
      }
      const format = detectFormat(out.bytes, out.name);
      const validation = validateAsset(format, out.bytes);
      if (!validation.ok) {
        throw new GenerationError(ERR.OUTPUT_INVALID, `generated output ${out.name} failed format validation: ${(validation.errors ?? []).join('; ')}`);
      }
      let quality: Record<string, unknown> | undefined;
      if (this.opts.outputGate) {
        const gate = this.opts.outputGate(task.kind, out.name, out.bytes);
        if (!gate.ok) {
          throw new GenerationError(ERR.OUTPUT_INVALID, `generated output ${out.name} failed the M36 quality gate: ${gate.errors.join('; ')}`);
        }
        const report = gate.report as {
          reportHash?: string; verdict?: string; algorithmVersion?: string;
          issues?: { type: string; message: string; severity: string; waived?: boolean }[];
          waivers?: { id: string; issueType: string; reason: string }[];
          effectiveWaivers?: string[];
          metrics?: Record<string, unknown>;
        } | undefined;
        if (report) {
          quality = {
            reportHash: report.reportHash,
            verdict: report.verdict,
            algorithmVersion: report.algorithmVersion,
            warnings: (report.issues ?? [])
              .filter((i) => i.severity === 'warning' || i.waived)
              .map((i) => ({ type: i.type, message: i.message, severity: i.severity })),
            waivers: (report.waivers ?? []).filter((w) => (report.effectiveWaivers ?? []).includes(w.id)),
            metrics: report.metrics,
          };
        } else if (gate.warnings && gate.warnings.length > 0) {
          quality = { warnings: gate.warnings.map((w) => ({ type: 'gate-warning', message: w })) };
        }
      }
      const license = buildGenerationLicense({
        providerId: provider.id,
        providerDisplayName: provider.displayName,
        model,
        task,
        outputHash,
        inputs: provenance,
        generatedAt,
        ...(forceNote ? { forceUnverifiedNote: forceNote } : {}),
      });
      prepared.push({ out, license, ...(quality ? { quality } : {}) });
    }

    // Pass 2: import (each import is atomic in the library store).
    for (const { out, license, quality } of prepared) {
      const outcome = this.library.importAsset(out.bytes, out.name, {
        license,
        sourceKind: 'ai-generated',
        sourceDetail: provider.id,
        tags: ['ai-generated', ...(task.testFixture ? ['test-fixture'] : [])],
        category: task.kind,
        extraMetadata: {
          generation: {
            providerId: provider.id,
            model,
            taskId: task.taskId,
            outputHash: createHash('sha256').update(out.bytes).digest('hex'),
            ...(out.metadata ?? {}),
          },
          ...(quality ? { quality } : {}),
        },
      });
      if (!outcome.ok || !outcome.entry) {
        throw new GenerationError(ERR.OUTPUT_INVALID, `library import failed for ${out.name}: ${outcome.error ?? 'unknown'}`);
      }
      // Record generation provenance in entry metadata via license note
      // (already in modificationHistory) + task output ref.
      task.outputs.push({ assetId: outcome.entry.assetId, contentHash: outcome.entry.contentHash, menu: this.library.menuOf(outcome.entry) });
    }
  }
}
