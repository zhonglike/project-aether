// M5 AI planning layer: natural-language requirement -> World Blueprint.
//
// Planning and execution are strictly separated (review #15): planners emit
// blueprint DATA only. The rule planner below is a local, deterministic
// implementation (keyword/template layout) — it is NOT an LLM and is
// labelled as such. The LLM planner goes through a provider adapter with a
// credential reference; without owner credentials it stays PARTIALLY
// VERIFIED and refuses to fabricate output. LLM/agent output is untrusted
// input: it must pass parseBlueprint + validateBlueprint before the
// executor will touch it.
import { mulberry32, type TerrainPreset } from '@aether/engine-core';
import {
  BLUEPRINT_FORMAT, BLUEPRINT_FORMAT_VERSION, parseBlueprint,
  type BlueprintPoi, type WorldBlueprint,
} from './blueprint.js';
import { hasErrors, validateBlueprint, type BlueprintIssue } from './validate.js';

export const LLM_PLANNER_STATUS = 'PARTIALLY VERIFIED' as const;

export class PlannerError extends Error {
  constructor(public code: string, message: string, public issues: BlueprintIssue[] = []) {
    super(message);
    this.name = 'PlannerError';
  }
}

export interface PlanTraceEntry { rule: string; detail: string }

export interface PlanResult {
  blueprint: WorldBlueprint;
  trace: PlanTraceEntry[];
  warnings: string[];
  planner: 'rule' | 'llm' | 'agent';
}

export interface PlanOptions {
  seed?: number;
  name?: string;
  blueprintId?: string;
  mode?: 'commercial' | 'noncommercial';
}

function has(text: string, ...keys: string[]): boolean {
  return keys.some((k) => text.includes(k));
}

/**
 * Deterministic rule/template planner. Same text + seed -> same blueprint.
 * Layout: river runs north-south east of center; the village sits west of
 * it; a road runs village -> bridge -> far bank; forest/quest content lives
 * on the far bank so the bridge matters.
 */
export function planFromRequirement(text: string, opts: PlanOptions = {}): PlanResult {
  const trace: PlanTraceEntry[] = [];
  const warnings: string[] = [];
  const t = text.toLowerCase();
  const seed = opts.seed ?? 7;
  const rng = mulberry32(seed * 7919 + 13);

  let size = 256;
  if (has(t, '大型', '大世界', 'large', 'huge')) { size = 384; trace.push({ rule: 'size-large', detail: 'world size 384' }); }
  else if (has(t, '小型', '小世界', 'small')) { size = 192; trace.push({ rule: 'size-small', detail: 'world size 192' }); }

  let preset: TerrainPreset = 'hills';
  let amplitude = 16;
  if (has(t, '山地', '高山', 'mountain')) { preset = 'mountains'; amplitude = 38; }
  else if (has(t, '峡谷', 'canyon')) { preset = 'canyon'; amplitude = 26; }
  else if (has(t, '岛屿', '海岛', 'island')) { preset = 'island'; amplitude = 14; }
  else if (has(t, '河谷', 'valley')) { preset = 'valley'; amplitude = 20; }
  else if (has(t, '平原', 'plains', '草原')) { preset = 'plains'; amplitude = 6; }
  trace.push({ rule: 'terrain-preset', detail: `${preset} amplitude ${amplitude}` });

  const half = size / 2;
  const wantRiver = has(t, '河流', '河', 'river', '溪流') || preset === 'valley';
  const wantLake = has(t, '湖泊', '湖', 'lake');
  const wantVillage = has(t, '村庄', '村子', '小镇', '城镇', 'village', 'town') || true;
  const wantForest = has(t, '森林', '树林', 'forest', 'woods');
  const wantQuest = has(t, '任务', 'quest', '水晶', 'crystal', '收集', 'collect');
  const wantGate = has(t, '机关', '拉杆', 'lever', '大门', 'gate');

  const riverX = Math.round(size * 0.12 + (rng() - 0.5) * 10);
  const village = { x: -Math.round(size * 0.22), z: Math.round((rng() - 0.5) * 20) };
  const farBank = { x: riverX + Math.round(size * 0.22), z: village.z + Math.round((rng() - 0.5) * 16) };

  const bp: WorldBlueprint = {
    format: BLUEPRINT_FORMAT,
    formatVersion: BLUEPRINT_FORMAT_VERSION,
    blueprintId: opts.blueprintId ?? `world-${seed}`,
    name: opts.name ?? 'Planned World',
    version: 1,
    seed,
    world: { size, terrainPreset: preset, amplitude, waterLevel: -2, cellSize: 2 },
    regions: [],
    waterways: [],
    roads: [],
    bridges: [],
    settlements: [],
    vegetation: [],
    pois: [],
    assetPolicy: { mode: opts.mode ?? 'noncommercial', useGeneratedBuildings: true, allowLibraryAssets: true },
    constraints: [{ kind: 'maxSettlementSlope', value: 0.55 }],
  };

  if (wantVillage) {
    bp.settlements.push({
      id: 'village', name: 'Village', center: village, radius: 26,
      buildingCount: has(t, '城镇', 'town') ? 10 : 6, style: has(t, '城镇', 'town') ? 'town' : 'village',
    });
    bp.regions.push({ id: 'region-village', name: 'Village', kind: 'village', center: village, radius: 34 });
    trace.push({ rule: 'settlement-village', detail: `village at (${village.x},${village.z})` });
  }

  if (wantRiver) {
    const bend = Math.round((rng() - 0.5) * 14);
    bp.waterways.push({
      id: 'river-main', kind: 'river', width: 7,
      points: [
        { x: riverX + bend, z: -half + 8 },
        { x: riverX - bend, z: -Math.round(size * 0.2) },
        { x: riverX, z: village.z },
        { x: riverX + bend, z: Math.round(size * 0.2) },
        { x: riverX - bend, z: half - 8 },
      ],
    });
    trace.push({ rule: 'river-north-south', detail: `river near x=${riverX}` });
    // Main road: village -> river crossing -> far bank. The executor inserts
    // the bridge at the crossing; an explicit bridge pins the crossing point.
    bp.roads.push({
      id: 'road-main', width: 5, surface: 'stone',
      points: [{ ...village }, { x: riverX - 12, z: village.z }, { x: riverX + 12, z: farBank.z }, { ...farBank }],
      connects: ['village', 'player-start'],
    });
    bp.bridges.push({
      id: 'bridge-main',
      from: { x: riverX - 9, z: village.z + (farBank.z - village.z) * 0.42 },
      to: { x: riverX + 9, z: village.z + (farBank.z - village.z) * 0.58 },
      width: 5,
    });
    trace.push({ rule: 'road+bridge', detail: 'main road crosses the river with an explicit bridge' });
  } else {
    bp.roads.push({
      id: 'road-main', width: 5, surface: 'stone',
      points: [{ ...village }, { ...farBank }],
      connects: ['village', 'player-start'],
    });
    trace.push({ rule: 'road-main', detail: 'direct road to the far clearing' });
  }

  if (wantLake) {
    bp.waterways.push({ id: 'lake-1', kind: 'lake', center: { x: -Math.round(size * 0.3), z: Math.round(size * 0.28) }, radius: 16 });
    bp.regions.push({ id: 'region-lake', name: 'Lake Shore', kind: 'lakeshore', center: { x: -Math.round(size * 0.3), z: Math.round(size * 0.28) }, radius: 24 });
    trace.push({ rule: 'lake', detail: 'lake in the south-west' });
  }

  if (wantForest || wantQuest) {
    bp.vegetation.push({
      id: 'forest-east', kind: 'forest', center: { x: farBank.x + 14, z: farBank.z - 10 },
      radius: 34, density: 0.65, maxSlope: 0.7, minWaterDistance: 6,
    });
    bp.regions.push({ id: 'region-forest', name: 'East Forest', kind: 'forest', center: { x: farBank.x + 14, z: farBank.z - 10 }, radius: 40 });
    trace.push({ rule: 'forest-east', detail: 'forest on the far bank' });
  }
  bp.vegetation.push({
    id: 'grove-west', kind: 'mixed', center: { x: village.x - 22, z: village.z + 18 },
    radius: 22, density: 0.4, maxSlope: 0.7, minWaterDistance: 6,
  });
  if (preset === 'mountains' || has(t, '岩石', 'rock')) {
    bp.vegetation.push({
      id: 'rocks-north', kind: 'rocks', center: { x: 0, z: -Math.round(size * 0.32) },
      radius: 30, density: 0.5, maxSlope: 1.2, minWaterDistance: 4,
    });
    bp.regions.push({ id: 'region-mountains', name: 'North Rocks', kind: 'mountains', center: { x: 0, z: -Math.round(size * 0.32) }, radius: 36 });
  }

  const pois: BlueprintPoi[] = [
    { id: 'player-start', kind: 'playerStart', position: { x: village.x + 4, z: village.z + 6 }, yawDeg: 90 },
    { id: 'elder', kind: 'npc', position: { x: village.x, z: village.z - 3 }, name: 'Elder', nameKey: 'npc.elder.name' },
    { id: 'signpost-bridge', kind: 'signpost', position: { x: riverX - 14, z: village.z + 3 }, name: 'To the east forest' },
  ];
  if (wantQuest) {
    const spots = [
      { x: farBank.x + 6, z: farBank.z - 6 },
      { x: farBank.x + 16, z: farBank.z + 4 },
      { x: farBank.x + 2, z: farBank.z + 12 },
    ];
    spots.forEach((p, i) => pois.push({ id: `crystal-${i + 1}`, kind: 'crystal', position: p }));
    bp.gameplay = {
      questId: 'crystal-quest', title: 'Gather the east crystals', titleKey: 'quest.eastCrystals.title', completeTextKey: 'quest.eastCrystals.complete',
      collectItem: 'crystal', collectCount: 3, rewardItem: 'star',
      ...(wantGate ? { leverPoiId: 'lever-bridge', gatePoiId: 'gate-bridge' } : {}),
    };
    trace.push({ rule: 'quest-crystals', detail: '3 crystals on the far bank' });
  }
  if (wantGate && wantRiver) {
    pois.push({ id: 'lever-bridge', kind: 'lever', position: { x: riverX - 11, z: village.z - 2 } });
    pois.push({ id: 'gate-bridge', kind: 'gate', position: { x: riverX + 10, z: village.z + (farBank.z - village.z) * 0.6 } });
    if (!bp.gameplay) {
      bp.gameplay = {
        questId: 'crystal-quest', title: 'Gather the east crystals', titleKey: 'quest.eastCrystals.title', completeTextKey: 'quest.eastCrystals.complete',
        collectItem: 'crystal', collectCount: 3, rewardItem: 'star',
        leverPoiId: 'lever-bridge', gatePoiId: 'gate-bridge',
      };
      [{ x: farBank.x + 6, z: farBank.z - 6 }, { x: farBank.x + 16, z: farBank.z + 4 }, { x: farBank.x + 2, z: farBank.z + 12 }]
        .forEach((p, i) => pois.push({ id: `crystal-${i + 1}`, kind: 'crystal', position: p }));
    }
    trace.push({ rule: 'lever-gate', detail: 'lever west of the bridge opens the east gate' });
  }
  bp.pois = pois;

  const parsed = parseBlueprint(bp);
  if (!parsed.ok || !parsed.blueprint) {
    throw new PlannerError('PLANNER_INVALID', `rule planner produced an invalid blueprint: ${parsed.errors.join('; ')}`);
  }
  const issues = validateBlueprint(parsed.blueprint);
  if (hasErrors(issues)) {
    throw new PlannerError('PLANNER_INVALID', 'rule planner blueprint failed validation', issues);
  }
  for (const i of issues) if (i.severity === 'warning') warnings.push(`${i.code}: ${i.message}`);
  return { blueprint: parsed.blueprint, trace, warnings, planner: 'rule' };
}

/**
 * Accept a blueprint from untrusted JSON (LLM output, agent channel file).
 * Parse + validate; any error rejects the whole input — nothing executes.
 */
export function planFromUntrustedJson(json: unknown, planner: 'llm' | 'agent'): PlanResult {
  const parsed = parseBlueprint(json);
  if (!parsed.ok || !parsed.blueprint) {
    throw new PlannerError('UNTRUSTED_INVALID', `untrusted blueprint rejected: ${parsed.errors.join('; ')}`);
  }
  const issues = validateBlueprint(parsed.blueprint);
  if (hasErrors(issues)) {
    throw new PlannerError('UNTRUSTED_INVALID', 'untrusted blueprint failed spatial validation', issues);
  }
  return {
    blueprint: parsed.blueprint,
    trace: [{ rule: `${planner}-input`, detail: 'blueprint accepted after parse + validation' }],
    warnings: issues.filter((i) => i.severity === 'warning').map((i) => `${i.code}: ${i.message}`),
    planner,
  };
}

export interface LlmPlanner {
  readonly status: typeof LLM_PLANNER_STATUS;
  plan(text: string, opts?: PlanOptions): Promise<PlanResult>;
}

/**
 * LLM planner adapter. Without owner credentials it refuses explicitly
 * (CREDENTIALS_MISSING) and never fabricates a blueprint; the real call
 * path activates only when a credential reference is configured, and its
 * output still passes through planFromUntrustedJson.
 */
export function createLlmPlanner(opts: { credentialRef?: string; callModel?: (prompt: string) => Promise<unknown> }): LlmPlanner {
  return {
    status: LLM_PLANNER_STATUS,
    async plan(text, planOpts) {
      if (!opts.credentialRef || !opts.callModel) {
        throw new PlannerError('CREDENTIALS_MISSING', 'LLM planner has no owner credentials configured; use the rule planner or the agent channel');
      }
      const raw = await opts.callModel(
        `Produce a World Blueprint JSON (format aether-world-blueprint v1) for this requirement. Reply with JSON only.\nRequirement: ${text}\nSeed: ${planOpts?.seed ?? 7}`,
      );
      return planFromUntrustedJson(raw, 'llm');
    },
  };
}
