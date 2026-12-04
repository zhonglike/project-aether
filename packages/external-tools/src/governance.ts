// M38 governance-chain import: tool outputs are untrusted input.
//
// Every output passes M2 format validation -> M36 quality gate (3D) ->
// M16 license registration before it becomes a library asset. Placement is
// a separate M0 command issued by the editor; this module has no scene
// write path by construction (asserted in tests).
import * as fs from 'node:fs';
import { detectFormat, validateAsset } from '@aether/asset-pipeline';
import type { LibraryStore } from '@aether/asset-library';
import { applyToolDeclaration, layerFromCatalog, type LicenseRecord } from '@aether/engine-core';
import { gateModelBytes, normalizeOrigin, writeGlb, type QualityReport, type QualityWaiver } from '@aether/modeling';
import { sha256Hex } from './security.js';
import {
  TOOL_ERR, ToolError, type StagedOutput, type ToolOutputRef, type ToolRecord, type ToolTask,
} from './types.js';

const MODEL_FORMATS = new Set(['glb', 'gltf', 'obj', 'stl']);

export function summarizeQuality(report: QualityReport): Record<string, unknown> {
  return {
    reportHash: report.reportHash,
    verdict: report.verdict,
    algorithmVersion: report.algorithmVersion,
    thresholds: report.thresholds,
    warnings: report.issues
      .filter((i) => i.severity === 'warning' || i.waived)
      .map((i) => ({ type: i.type, message: i.message, severity: i.severity })),
    waivers: report.waivers.filter((w) => report.effectiveWaivers.includes(w.id)),
    metrics: {
      triangles: report.metrics.triangles,
      vertices: report.metrics.vertices,
      partIntersections: report.metrics.partIntersections,
      uvOverlapAccidentalRatio: report.metrics.uvOverlapAccidentalRatio,
      uvOverlapIntentionalRatio: report.metrics.uvOverlapIntentionalRatio,
      uvOverlapDetails: report.metrics.uvOverlapDetails,
    },
  };
}

export function buildToolLicense(input: {
  tool: ToolRecord;
  task: ToolTask;
  outputHash: string;
  inputs: { assetId: string; menu: string }[];
  generatedAt?: string;
}): LicenseRecord {
  const def = input.tool.definition;
  const generatedAt = input.generatedAt ?? new Date().toISOString();
  const declared = def.declaredLicenseId;
  const tainted = input.inputs.some((i) => i.menu !== 'commercial');
  const assetLayer = layerFromCatalog(
    declared ?? 'unknown',
    'unverified',
    declared
      ? `license declared by external tool ${def.id}; not independently verified`
      : 'external tool output; no license evidence recorded',
  );
  return {
    asset: assetLayer,
    generatedOutput: layerFromCatalog(
      declared ?? 'unknown',
      'unverified',
      `produced by external tool ${def.id}${input.tool.version ? ` v${input.tool.version}` : ''} task ${input.task.taskId}; tool terms not verified${tainted ? '; input asset license does not clearly permit commercial derivatives' : ''}`,
    ),
    author: def.displayName,
    sourceUrl: '',
    acquiredAt: generatedAt,
    modificationHistory: [
      { at: generatedAt, note: `external-tool:${def.id}${input.tool.version ? `@${input.tool.version}` : ''} task ${input.task.taskId} operation ${input.task.operationId} output sha256:${input.outputHash}` },
    ],
    // Review #15 three-state: a tool's license claim is a declaration only.
    // It is recorded separately from evidence and can never self-verify.
    declaration: {
      state: 'DECLARED',
      ...(declared ? { declaredLicenseId: declared } : {}),
      declaredBy: `external-tool:${def.id}`,
      declaredAt: generatedAt,
    },
  };
}

export interface GovernanceOptions {
  normalizeOrigin?: boolean;
  waivers?: QualityWaiver[];
}

interface PreparedOutput {
  name: string;
  bytes: Uint8Array;
  quality?: Record<string, unknown>;
  transformNote?: string;
}

/**
 * Validate and import staged tool outputs. Pass 1 validates every output
 * (M2 + M36) before pass 2 imports any, so a defective output rejects the
 * whole task with zero library pollution.
 */
export function governOutputs(
  deps: { library: LibraryStore },
  tool: ToolRecord,
  task: ToolTask,
  staged: StagedOutput[],
  opts: GovernanceOptions = {},
): ToolOutputRef[] {
  if (staged.length === 0) {
    throw new ToolError(TOOL_ERR.OUTPUT_INVALID, 'tool produced no outputs');
  }
  const dependencies = new Map<string, Uint8Array>();
  for (const s of staged) dependencies.set(s.name, fs.readFileSync(s.path));

  const prepared: PreparedOutput[] = [];
  for (const s of staged) {
    let bytes = dependencies.get(s.name)!;
    if (sha256Hex(bytes) !== s.sha256) {
      throw new ToolError(TOOL_ERR.OUTPUT_INVALID, `staged output ${s.name} changed after collection`);
    }
    const format = detectFormat(bytes, s.name);
    const validation = validateAsset(format, bytes);
    if (!validation.ok) {
      throw new ToolError(TOOL_ERR.OUTPUT_INVALID, `tool output ${s.name} failed M2 format validation: ${(validation.errors ?? []).join('; ')}`);
    }
    let name = s.name.split('/').pop() ?? s.name;
    let quality: Record<string, unknown> | undefined;
    let transformNote: string | undefined;
    if (MODEL_FORMATS.has(format)) {
      let gate = gateModelBytes(bytes, name, { waivers: opts.waivers ?? [] }, dependencies);
      const unsupported = gate.warnings.filter((w) => w.startsWith('unsupported'));
      if (unsupported.length > 0) {
        throw new ToolError(TOOL_ERR.OUTPUT_INVALID, `tool output ${name} uses unsupported model features: ${unsupported.join('; ')}`);
      }
      if (!gate.ok && opts.normalizeOrigin && gate.mesh && gate.errors.some((e) => e.startsWith('origin:'))) {
        const normalized = normalizeOrigin(gate.mesh);
        const rewritten = writeGlb(normalized);
        const regate = gateModelBytes(rewritten, name.replace(/\.(gltf|obj|stl)$/i, '.glb'), { waivers: opts.waivers ?? [] });
        if (regate.ok) {
          bytes = rewritten;
          name = name.replace(/\.(gltf|obj|stl)$/i, '.glb');
          gate = regate;
          transformNote = 'origin normalized to bottom-center and rewritten as GLB (explicit task parameter)';
        }
      }
      if (!gate.ok || !gate.report) {
        throw new ToolError(TOOL_ERR.OUTPUT_INVALID, `tool output ${name} failed the M36 quality gate: ${gate.errors.join('; ')}`);
      }
      quality = summarizeQuality(gate.report);
    }
    prepared.push({ name, bytes, ...(quality ? { quality } : {}), ...(transformNote ? { transformNote } : {}) });
  }

  const inputMenus = task.inputs
    .filter((i) => i.assetId)
    .map((i) => {
      const entry = deps.library.get(i.assetId!);
      return { assetId: i.assetId!, menu: entry ? deps.library.menuOf(entry) : 'unverified' };
    });

  const refs: ToolOutputRef[] = [];
  for (const p of prepared) {
    const outputHash = sha256Hex(p.bytes);
    const license = buildToolLicense({ tool, task, outputHash, inputs: inputMenus });
    const outcome = deps.library.importAsset(p.bytes, p.name, {
      license,
      sourceKind: 'external-tool',
      sourceDetail: tool.definition.id,
      tags: ['external-tool', tool.definition.id],
      category: 'external-tool',
      extraMetadata: {
        externalTool: {
          toolId: tool.definition.id,
          toolVersion: tool.version ?? null,
          transport: tool.definition.transport,
          supportLevel: tool.definition.supportLevel,
          taskId: task.taskId,
          operationId: task.operationId,
          outputHash,
          evidenceClass: task.evidenceClass,
          declaredLicenseId: tool.definition.declaredLicenseId ?? null,
          inputs: inputMenus,
          ...(p.transformNote ? { transform: p.transformNote } : {}),
        },
        ...(p.quality ? { quality: p.quality } : {}),
      },
    });
    if (!outcome.ok || !outcome.entry) {
      throw new ToolError(TOOL_ERR.OUTPUT_INVALID, `library import failed for ${p.name}: ${outcome.error ?? 'unknown'}`);
    }
    // Review #15: a tool declaration landing on already-known content must
    // not overwrite recorded license evidence. A conflicting claim moves the
    // entry to CONFLICTED (quarantine) with the evidence preserved.
    let entry = outcome.entry;
    if (outcome.duplicate) {
      const merged = applyToolDeclaration(entry.license, {
        ...(tool.definition.declaredLicenseId ? { licenseId: tool.definition.declaredLicenseId } : {}),
        declaredBy: `external-tool:${tool.definition.id}`,
      });
      if (merged.declaration?.state === 'CONFLICTED' && entry.license.declaration?.state !== 'CONFLICTED') {
        const updated = deps.library.setLicense(
          entry.assetId, merged,
          `external tool ${tool.definition.id} declaration conflicts with recorded license evidence; quarantined (review #15)`,
        );
        if (updated.ok && updated.entry) entry = updated.entry;
      }
    }
    refs.push({
      assetId: entry.assetId,
      contentHash: entry.contentHash,
      menu: deps.library.menuOf(entry),
      name: p.name,
    });
  }
  return refs;
}
