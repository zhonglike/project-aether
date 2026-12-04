// F7 seed randomizer + variant generation: derive a same-source
// variant of a blueprint under a new seed. Template blueprints
// rebuild from their template+parameters; other blueprints are
// reseeded and their settlements/POIs re-snapped onto the new
// terrain (structure preserved). Variants are previewed and
// validated before any commit; committing goes through the existing
// single-transaction worldGenerate, so one Undo restores the prior
// world and a failed generation leaves the scene untouched.
import { generateTerrain, sampleHeight, sampleSlope, type TerrainGrid } from '@aether/engine-core';
import { terrainParamsFor, type BlueprintPoint, type WorldBlueprint } from './blueprint.js';
import { buildPresetBlueprint, type PresetTemplateId } from './presets.js';
import { validateAgainstTerrain, validateBlueprint, type BlueprintIssue } from './validate.js';

export interface VariantResult {
  ok: boolean;
  seed: number;
  blueprint: WorldBlueprint;
  issues: BlueprintIssue[];
  source: 'template' | 'reseed';
}

interface TemplateMeta {
  templateId: PresetTemplateId;
  generatorVersion: string;
  parameters: { seed?: number; size?: number; mode?: 'commercial' | 'noncommercial' };
}

function templateMetaOf(bp: WorldBlueprint): TemplateMeta | null {
  const meta = bp['template'] as TemplateMeta | undefined;
  if (!meta || typeof meta.templateId !== 'string' || !meta.parameters) return null;
  return meta;
}

function snap(grid: TerrainGrid, p: BlueprintPoint, waterLevel: number, maxSlope: number): BlueprintPoint {
  const valid = (x: number, z: number) => sampleSlope(grid, x, z) <= maxSlope && sampleHeight(grid, x, z) > waterLevel + 0.5;
  if (valid(p.x, p.z)) return { x: Math.round(p.x), z: Math.round(p.z) };
  for (let r = 4; r <= 48; r += 4) {
    const steps = Math.max(8, Math.floor(r / 2));
    for (let i = 0; i < steps; i++) {
      const a = (i / steps) * Math.PI * 2;
      const x = p.x + Math.cos(a) * r;
      const z = p.z + Math.sin(a) * r;
      if (valid(x, z)) return { x: Math.round(x), z: Math.round(z) };
    }
  }
  return { x: Math.round(p.x), z: Math.round(p.z) };
}

function reseed(bp: WorldBlueprint, seed: number): WorldBlueprint {
  const out = structuredClone(bp);
  out.seed = seed;
  out.version = bp.version + 1;
  out.blueprintId = `${bp.blueprintId}-v${seed}`;
  const grid = generateTerrain(terrainParamsFor(out));
  const waterLevel = out.world.waterLevel ?? -2;
  // Re-snap settlements; road endpoints anchored at settlement centers follow.
  const moved = new Map<string, BlueprintPoint>();
  for (const s of out.settlements) {
    const snapped = snap(grid, s.center, waterLevel, 0.5);
    moved.set(s.id, snapped);
    s.center = snapped;
  }
  for (const road of out.roads) {
    road.points = road.points.map((p) => {
      for (const s of bp.settlements) {
        if (Math.hypot(p.x - s.center.x, p.z - s.center.z) <= 1) return moved.get(s.id)!;
      }
      return p;
    });
  }
  for (const region of out.regions) {
    const m = moved.get(region.id.replace('region-', 'settlement-')) ?? [...moved.values()].find((v) => Math.hypot(v.x - region.center.x, v.z - region.center.z) <= 1);
    if (m) region.center = m;
  }
  for (const poi of out.pois) {
    poi.position = snap(grid, poi.position, waterLevel, poi.kind === 'playerStart' || poi.kind === 'npc' ? 0.6 : 0.8);
  }
  return out;
}

export function variantBlueprint(bp: WorldBlueprint, seed: number): VariantResult {
  const meta = templateMetaOf(bp);
  let variant: WorldBlueprint;
  let source: 'template' | 'reseed';
  if (meta) {
    variant = buildPresetBlueprint(meta.templateId, {
      seed,
      ...(meta.parameters.size !== undefined ? { size: meta.parameters.size } : {}),
      ...(meta.parameters.mode !== undefined ? { mode: meta.parameters.mode } : {}),
      name: bp.name,
    });
    variant.version = bp.version + 1;
    source = 'template';
  } else {
    variant = reseed(bp, seed);
    source = 'reseed';
  }
  variant['variant'] = { fromBlueprintId: bp.blueprintId, fromSeed: bp.seed, seed, source };
  const issues = validateBlueprint(variant);
  issues.push(...validateAgainstTerrain(variant, generateTerrain(terrainParamsFor(variant))));
  return { ok: !issues.some((i) => i.severity === 'error'), seed, blueprint: variant, issues, source };
}

/** Random seed in [1, 2^31). Displayed to the user before commit. */
export function randomSeed(): number {
  return 1 + Math.floor(Math.random() * 0x7ffffffe);
}
