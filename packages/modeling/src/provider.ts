// M36 procedural 3D provider: exposes the parametric generator library
// through the M4 GenerationProvider interface.
//
// Honest labeling (review #13): verification VERIFIED is scoped to the
// procedural generators in this package — local, deterministic generation
// with reproducible evidence (quality-gate tests). This is NOT neural
// text-to-3d: geometry comes from parametric code, the prompt text is
// recorded for provenance but does not drive geometry; generator
// parameters (snapshot.params) do. Input images can be bound as baseColor
// textures (param textureInput = input assetId); their license state
// taints the output through the standard M4 input-provenance path.
import { ERR, GenerationError, type GenerationProvider, type ProviderModel } from '@aether/providers';
import { GENERATORS, coerceParams, generatorById } from './generators.js';
import { writeGlb, imageSize } from './gltf.js';
import { qualityGate } from './quality.js';
import { budgetReport } from './lod.js';
import type { MeshData, TextureImage } from './mesh.js';

export const PROCEDURAL_PROVIDER_ID = 'aether-procedural-3d';

function modelForGenerator(id: string, displayName: string): ProviderModel {
  return {
    modelId: id,
    displayName,
    weightsLicenseId: 'Aether-Procedural-1.0',
    codeLicenseId: 'Aether-Procedural-1.0',
    outputLicenseId: 'Aether-Procedural-1.0',
    outputTermsNote: 'procedural generator code is part of Project Aether itself; output rights belong to the project owner; parameters are owner-supplied (see Aether-Procedural-1.0 catalog entry)',
    outputTermsVerified: true,
    weightsTermsVerified: true,
    codeTermsVerified: true,
  };
}

export const procedural3dProvider: GenerationProvider = {
  id: PROCEDURAL_PROVIDER_ID,
  displayName: 'Aether Procedural 3D (parametric generators)',
  verification: 'VERIFIED',
  models: GENERATORS.map((g) => modelForGenerator(g.id, g.displayName)),
  capabilities: () => [{
    kind: 'model',
    formats: ['glb'],
    params: [...new Set(GENERATORS.flatMap((g) => g.params.map((p) => p.name))), 'textureInput'],
    acceptsInputs: true,
    limits: 'parametric/procedural generation only (no neural text-to-3d); prompt text is provenance, geometry is driven by generator parameters; output must pass the M36 quality gate',
  }],
  async generate(req) {
    const def = generatorById(req.modelId);
    if (!def) throw new GenerationError(ERR.CAPABILITY_UNSUPPORTED, `unknown generator ${req.modelId}`);
    const { textureInput, ...genParams } = req.snapshot.params;
    const { ok, errors, coerced } = coerceParams(def, genParams);
    if (!ok) throw new GenerationError(ERR.OUTPUT_INVALID, `invalid generator parameters: ${errors.join('; ')}`);
    const mesh = def.generate(coerced);

    // Optional input texture binding (Agent-generated or library texture).
    let textureProvenance: string | undefined;
    if (typeof textureInput === 'string' && textureInput) {
      const bytes = req.inputBytes.get(textureInput);
      if (!bytes) throw new GenerationError(ERR.INPUT_NOT_FOUND, `textureInput asset ${textureInput} bytes unavailable`);
      const size = imageSize(bytes);
      if (size.width === 0) throw new GenerationError(ERR.OUTPUT_INVALID, `textureInput asset ${textureInput} is not a readable png/webp/jpeg image`);
      const tex: TextureImage = { id: `input-${textureInput}`, bytes, width: size.width, height: size.height, source: textureInput };
      bindBaseColorTexture(mesh, tex);
      textureProvenance = textureInput;
    }

    // Self-check before returning: a generator bug must surface here, and
    // the pipeline gate re-checks independently after GLB serialization.
    const gate = qualityGate(mesh);
    if (!gate.ok) {
      throw new GenerationError(ERR.OUTPUT_INVALID, `procedural output failed its own quality gate: ${gate.errors.join('; ')}`);
    }
    const budget = budgetReport(mesh);
    const glb = writeGlb(mesh);
    return [{
      name: `${def.id}-${String(coerced.seed ?? 1)}.glb`,
      bytes: glb,
      metadata: {
        generator: def.id,
        params: coerced,
        promptProvenance: req.snapshot.prompt,
        qualityReportHash: gate.report.reportHash,
        faces: budget.faces,
        drawCalls: budget.drawCalls,
        textureMemoryBytes: budget.textureMemoryBytes,
        ...(textureProvenance ? { textureInputAsset: textureProvenance } : {}),
        generationSource: 'procedural-parametric',
      },
    }];
  },
};

function bindBaseColorTexture(mesh: MeshData, tex: TextureImage): void {
  if (!mesh.textures.some((t) => t.id === tex.id)) mesh.textures.push(tex);
  const target = mesh.materials.find((m) => m.textures?.baseColor) ?? mesh.materials[0];
  if (!target) return;
  target.textures = { ...(target.textures ?? {}), baseColor: tex.id };
}
