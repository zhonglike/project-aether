// M4 provider adapter framework (review #12, layer 1).
//
// Providers declare capabilities with an honest verification label.
// Credentials are referenced by NAME only: the resolver reads the value
// from the process environment at call time and hands it to the adapter
// in memory. Values are never persisted, logged, returned to the
// frontend, or written into asset metadata. Without a credential an
// adapter that needs one fails with CREDENTIALS_MISSING — never with a
// placeholder or a fabricated call record.
import { ERR, GenerationError, type GenerationKind, type PromptSnapshot } from './types.js';

export type CapabilityVerification = 'VERIFIED' | 'PARTIALLY_VERIFIED' | 'UNVERIFIED' | 'TEST_DOUBLE';

export interface ProviderCapability {
  kind: GenerationKind;
  /** Output formats this provider can produce for the kind. */
  formats: string[];
  /** Parameter names accepted (seed, width, ...). */
  params: string[];
  /** Whether reference/input assets are supported. */
  acceptsInputs: boolean;
  limits: string;
}

export interface ProviderModel {
  modelId: string;
  displayName: string;
  /** Model-weights license id when known (SPDX-style), else undefined. */
  weightsLicenseId?: string;
  /** Model-code license id when known. */
  codeLicenseId?: string;
  /** Output-terms license id declared by the provider, when known. */
  outputLicenseId?: string;
  /** How the output terms were established. */
  outputTermsNote: string;
  /** True only when output terms were verified against provider docs. */
  outputTermsVerified: boolean;
  /**
   * True only when the weights/code license was independently verified
   * (e.g. the generator code lives in this repository — M36 procedural
   * provider). External providers leave this false: a declared license id
   * alone is not verification.
   */
  weightsTermsVerified?: boolean;
  codeTermsVerified?: boolean;
}

export interface GenerationRequest {
  taskId: string;
  kind: GenerationKind;
  modelId: string;
  snapshot: PromptSnapshot;
  /** Input asset bytes by assetId (resolved by the service). */
  inputBytes: Map<string, Uint8Array>;
}

export interface GenerationOutput {
  /** File name for the produced asset (extension drives format detection). */
  name: string;
  bytes: Uint8Array;
  /** Provider-reported metadata (seed actually used, cost, ...). */
  metadata: Record<string, unknown>;
}

export interface ProviderContext {
  signal: AbortSignal;
  /** Resolved credential value, in memory only. Undefined when not needed. */
  credential?: string;
}

export interface GenerationProvider {
  id: string;
  displayName: string;
  verification: CapabilityVerification;
  /** Credential reference name (env suffix), e.g. 'OPENAI_API_KEY'. */
  credentialRef?: string;
  models: ProviderModel[];
  capabilities(): ProviderCapability[];
  generate(req: GenerationRequest, ctx: ProviderContext): Promise<GenerationOutput[]>;
}

/** Resolve a credential reference from the environment. Never logged. */
export function resolveCredential(ref: string | undefined, env: NodeJS.ProcessEnv = process.env): string | undefined {
  if (!ref) return undefined;
  const v = env[`AETHER_CRED_${ref}`] ?? env[ref];
  return v && v.length > 0 ? v : undefined;
}

export function requireCredential(provider: GenerationProvider, env?: NodeJS.ProcessEnv): string {
  const v = resolveCredential(provider.credentialRef, env);
  if (!v) {
    throw new GenerationError(
      ERR.CREDENTIALS_MISSING,
      `provider ${provider.id} requires credential reference ${provider.credentialRef ?? '(none declared)'}; no value is configured. Real generation is PARTIALLY VERIFIED until the owner provides credentials.`,
    );
  }
  return v;
}

export function capabilityFor(provider: GenerationProvider, kind: GenerationKind): ProviderCapability {
  const cap = provider.capabilities().find((c) => c.kind === kind);
  if (!cap) throw new GenerationError(ERR.CAPABILITY_UNSUPPORTED, `provider ${provider.id} does not support kind ${kind}`);
  return cap;
}

export function modelFor(provider: GenerationProvider, modelId: string): ProviderModel {
  const m = provider.models.find((x) => x.modelId === modelId);
  if (!m) throw new GenerationError(ERR.CAPABILITY_UNSUPPORTED, `provider ${provider.id} has no model ${modelId}`);
  return m;
}

/**
 * Declared real-provider adapters (layer 2). Capability metadata only:
 * generate() refuses honestly — CREDENTIALS_MISSING without a credential,
 * PROVIDER_NOT_IMPLEMENTED with one — until the owner-authorized real
 * integration lands and is verified end to end. License-term fields are
 * marked unverified; see docs/M4_PROVIDER_ONBOARDING.md.
 */
function declaredProvider(p: Omit<GenerationProvider, 'generate'>): GenerationProvider {
  return {
    ...p,
    async generate(_req, ctx) {
      if (!ctx.credential) requireCredential(p as GenerationProvider);
      throw new GenerationError(ERR.PROVIDER_NOT_IMPLEMENTED, `provider ${p.id} adapter is declared but its real integration is not implemented/verified yet (layer 2)`);
    },
  };
}

export const DECLARED_PROVIDERS: GenerationProvider[] = [
  declaredProvider({
    id: 'openai-images',
    displayName: 'OpenAI Images (declared, unverified)',
    verification: 'UNVERIFIED',
    credentialRef: 'OPENAI_API_KEY',
    models: [{
      modelId: 'gpt-image-1', displayName: 'GPT Image 1 (declared)',
      outputTermsNote: 'output terms not yet verified against current provider terms',
      outputTermsVerified: false,
    }],
    capabilities: () => [
      { kind: 'image', formats: ['png', 'jpeg'], params: ['size', 'quality', 'seed'], acceptsInputs: true, limits: 'declared only; not verified' },
      { kind: 'texture', formats: ['png'], params: ['size', 'seed'], acceptsInputs: true, limits: 'declared only; not verified' },
    ],
  }),
  declaredProvider({
    id: 'stability',
    displayName: 'Stability AI (declared, unverified)',
    verification: 'UNVERIFIED',
    credentialRef: 'STABILITY_API_KEY',
    models: [{
      modelId: 'stable-image-core', displayName: 'Stable Image Core (declared)',
      outputTermsNote: 'output terms not yet verified against current provider terms',
      outputTermsVerified: false,
    }],
    capabilities: () => [
      { kind: 'image', formats: ['png', 'jpeg'], params: ['seed', 'aspect_ratio'], acceptsInputs: true, limits: 'declared only; not verified' },
      { kind: 'texture', formats: ['png'], params: ['seed'], acceptsInputs: false, limits: 'declared only; not verified' },
    ],
  }),
  declaredProvider({
    id: 'tripo',
    displayName: 'Tripo 3D (declared, unverified)',
    verification: 'UNVERIFIED',
    credentialRef: 'TRIPO_API_KEY',
    models: [{
      modelId: 'tripo-v2', displayName: 'Tripo v2 (declared)',
      outputTermsNote: 'output terms not yet verified against current provider terms',
      outputTermsVerified: false,
    }],
    capabilities: () => [
      { kind: 'model', formats: ['glb'], params: ['seed'], acceptsInputs: true, limits: 'declared only; not verified' },
    ],
  }),
  declaredProvider({
    id: 'meshy',
    displayName: 'Meshy 3D (declared, unverified)',
    verification: 'UNVERIFIED',
    credentialRef: 'MESHY_API_KEY',
    models: [{
      modelId: 'meshy-4', displayName: 'Meshy 4 (declared)',
      outputTermsNote: 'output terms not yet verified against current provider terms',
      outputTermsVerified: false,
    }],
    capabilities: () => [
      { kind: 'model', formats: ['glb'], params: ['seed', 'topology'], acceptsInputs: true, limits: 'declared only; not verified; M36 quality gate applies to any real output before library import' },
    ],
  }),
];
