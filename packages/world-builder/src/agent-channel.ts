// M5 agent-mediated planning channel: the connected AI agent (main agent)
// fulfils world requirements by dropping a blueprint file, mirroring the M4
// agent-provider file channel. The channel is a trust boundary: results are
// hash-checked against the requirement manifest and must pass the same
// parse + validation as any untrusted planner output before execution.
import * as fs from 'node:fs';
import * as path from 'node:path';
import { canonicalJson, sha256Hex } from '@aether/engine-core';
import { blueprintHash } from './blueprint.js';
import { PlannerError, planFromUntrustedJson, type PlanResult } from './planner.js';

export interface WorldRequirementManifest {
  requirementId: string;
  text: string;
  seed: number;
  mode: 'commercial' | 'noncommercial';
  /** sha256 of canonical {requirementId, text, seed, mode}. */
  requestHash: string;
  createdAt: string;
}

export interface WorldBlueprintReceipt {
  requirementId: string;
  requestHash: string;
  blueprintHash: string;
  fulfilledBy: string;
  fulfilledAt: string;
}

export function worldChannelDirs(baseDir: string): { requests: string; results: string } {
  const requests = path.join(baseDir, 'requests');
  const results = path.join(baseDir, 'results');
  fs.mkdirSync(requests, { recursive: true });
  fs.mkdirSync(results, { recursive: true });
  return { requests, results };
}

export function requirementHash(m: Omit<WorldRequirementManifest, 'requestHash' | 'createdAt'>): string {
  return sha256Hex(canonicalJson({ requirementId: m.requirementId, text: m.text, seed: m.seed, mode: m.mode }));
}

/** Write a world requirement for the agent to fulfil. Returns the manifest. */
export function writeWorldRequirement(
  baseDir: string,
  input: { requirementId: string; text: string; seed?: number; mode?: 'commercial' | 'noncommercial' },
): WorldRequirementManifest {
  const { requests } = worldChannelDirs(baseDir);
  const base = {
    requirementId: input.requirementId,
    text: input.text,
    seed: input.seed ?? 7,
    mode: input.mode ?? 'noncommercial' as const,
  };
  const manifest: WorldRequirementManifest = {
    ...base,
    requestHash: requirementHash(base),
    createdAt: new Date().toISOString(),
  };
  fs.writeFileSync(path.join(requests, `${input.requirementId}.json`), JSON.stringify(manifest, null, 2));
  return manifest;
}

/**
 * Agent-side helper: fulfil a requirement with a blueprint (used by the
 * main agent at bridge acceptance; tests use it to exercise the channel).
 */
export function fulfillWorldRequirement(
  baseDir: string,
  manifest: WorldRequirementManifest,
  blueprint: unknown,
  fulfilledBy = 'agent',
): WorldBlueprintReceipt {
  const { results } = worldChannelDirs(baseDir);
  const parsed = planFromUntrustedJson(blueprint, 'agent');
  const receipt: WorldBlueprintReceipt = {
    requirementId: manifest.requirementId,
    requestHash: manifest.requestHash,
    blueprintHash: blueprintHash(parsed.blueprint),
    fulfilledBy,
    fulfilledAt: new Date().toISOString(),
  };
  fs.writeFileSync(
    path.join(results, `${manifest.requirementId}.json`),
    JSON.stringify({ receipt, blueprint: parsed.blueprint }, null, 2),
  );
  return receipt;
}

/**
 * Collect and verify an agent-fulfilled blueprint. Receipt hash, request
 * hash, and blueprint hash must all match; the blueprint then passes the
 * untrusted-input gate again on this side of the boundary.
 */
export function collectWorldBlueprint(baseDir: string, manifest: WorldRequirementManifest): PlanResult {
  const { results } = worldChannelDirs(baseDir);
  const file = path.join(results, `${manifest.requirementId}.json`);
  if (!fs.existsSync(file)) {
    throw new PlannerError('AGENT_RESULT_MISSING', `agent has not fulfilled requirement ${manifest.requirementId} yet`);
  }
  let payload: { receipt?: WorldBlueprintReceipt; blueprint?: unknown };
  try {
    payload = JSON.parse(fs.readFileSync(file, 'utf8')) as typeof payload;
  } catch {
    throw new PlannerError('AGENT_RESULT_INVALID', `agent result for ${manifest.requirementId} is not valid JSON`);
  }
  const receipt = payload.receipt;
  if (!receipt || receipt.requirementId !== manifest.requirementId || receipt.requestHash !== manifest.requestHash) {
    throw new PlannerError('AGENT_RECEIPT_MISMATCH', `agent receipt does not match requirement ${manifest.requirementId}`);
  }
  const plan = planFromUntrustedJson(payload.blueprint, 'agent');
  if (blueprintHash(plan.blueprint) !== receipt.blueprintHash) {
    throw new PlannerError('AGENT_RECEIPT_MISMATCH', 'agent blueprint hash does not match its receipt');
  }
  return plan;
}
