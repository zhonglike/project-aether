// M4 generation task model (review #12, layer 1).
//
// A generation task freezes its prompt + parameters into a versioned
// snapshot at creation time; the snapshot hash is recorded on every
// produced asset so any output can be traced to the exact inputs that
// produced it. Tasks carry an idempotency key: resubmitting the same
// key returns the existing task instead of generating twice.
import { createHash } from 'node:crypto';

export type GenerationKind = 'image' | 'texture' | 'model' | 'material' | 'audio' | 'description';

export type TaskStatus = 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled';

export interface PromptSnapshot {
  prompt: string;
  negativePrompt?: string;
  /** Provider-agnostic parameters (seed, size, style, ...). */
  params: Record<string, string | number | boolean>;
  /** sha256 over the canonical snapshot (prompt+negative+params+kind+provider+model). */
  versionHash: string;
  frozenAt: string;
}

export interface GenerationInput {
  /** Library asset used as input (e.g. img2img reference). */
  assetId: string;
  role: string;
}

export interface GenerationOutputRef {
  assetId: string;
  contentHash: string;
  menu: 'commercial' | 'noncommercial' | 'unverified';
}

export interface GenerationTask {
  taskId: string;
  idempotencyKey: string;
  kind: GenerationKind;
  providerId: string;
  modelId: string;
  snapshot: PromptSnapshot;
  inputs: GenerationInput[];
  status: TaskStatus;
  attempts: number;
  maxAttempts: number;
  createdAt: string;
  updatedAt: string;
  startedAt?: string;
  finishedAt?: string;
  /** Machine-readable failure code (CREDENTIALS_MISSING, PROVIDER_TIMEOUT, ...). */
  errorCode?: string;
  error?: string;
  outputs: GenerationOutputRef[];
  /** For description tasks: generated text (not a library file asset). */
  textOutput?: string;
  /** True when produced by the deterministic test double. */
  testFixture: boolean;
}

export function freezeSnapshot(input: {
  kind: GenerationKind;
  providerId: string;
  modelId: string;
  prompt: string;
  negativePrompt?: string;
  params?: Record<string, string | number | boolean>;
}): PromptSnapshot {
  const params = { ...(input.params ?? {}) };
  const canonical = JSON.stringify({
    kind: input.kind,
    providerId: input.providerId,
    modelId: input.modelId,
    prompt: input.prompt,
    negativePrompt: input.negativePrompt ?? '',
    params: Object.fromEntries(Object.entries(params).sort(([a], [b]) => a.localeCompare(b))),
  });
  return {
    prompt: input.prompt,
    ...(input.negativePrompt ? { negativePrompt: input.negativePrompt } : {}),
    params,
    versionHash: createHash('sha256').update(canonical).digest('hex'),
    frozenAt: new Date().toISOString(),
  };
}

export class GenerationError extends Error {
  constructor(public code: string, message: string) {
    super(message);
    this.name = 'GenerationError';
  }
}

export const ERR = {
  CREDENTIALS_MISSING: 'CREDENTIALS_MISSING',
  PROVIDER_NOT_IMPLEMENTED: 'PROVIDER_NOT_IMPLEMENTED',
  PROVIDER_NOT_FOUND: 'PROVIDER_NOT_FOUND',
  CAPABILITY_UNSUPPORTED: 'CAPABILITY_UNSUPPORTED',
  INPUT_LICENSE_REQUIRED: 'INPUT_LICENSE_REQUIRED',
  INPUT_NOT_FOUND: 'INPUT_NOT_FOUND',
  PROVIDER_TIMEOUT: 'PROVIDER_TIMEOUT',
  PROVIDER_FAILED: 'PROVIDER_FAILED',
  OUTPUT_INVALID: 'OUTPUT_INVALID',
  CANCELLED: 'CANCELLED',
} as const;
