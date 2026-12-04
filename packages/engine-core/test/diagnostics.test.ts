// M13 AI Visual Debugger verification: deterministic detectors, false-
// positive controls, authorized batch-fix transactions, staleness and
// explanation contracts. Detection is read-only; fixes execute only
// through the M0 CommandExecutor as a single transaction.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  CommandExecutor, MemoryPersistence, builtinRegistry, emptyScene,
  createGrid, setVertex, diagnoseScene, planBatchFix, templateExplainer,
  validateExplanationNumbers, LlmExplainer, sceneSnapshotHash,
  type SceneData, type EntityData, type CommandEnvelope, type TransactionEnvelope,
} from '../src/index.js';

const T = (x: number, y: number, z: number) => ({ position: { x, y, z }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } });

function entity(id: string, components: EntityData['components'], extra: Partial<EntityData> = {}): EntityData {
  return { id, name: id, parentId: null, tags: [], components, ...extra } as EntityData;
}

function box(id: string, x: number, y: number, z: number, size = 1, extra: Partial<EntityData> = {}): EntityData {
  return entity(id, {
    Transform: T(x, y, z),
    Collider: { shape: 'box', size: { x: size, y: size, z: size }, isTrigger: false },
    MeshRenderer: { mesh: { assetId: '' }, primitive: 'box', material: 'default' },
  }, extra);
}

/** Flat 128x128m scene, terrain height 0, bounds [-64,64]^2. */
function flatScene(entities: EntityData[]): SceneData {
  const scene = emptyScene('m13-test', 'M13');
  scene.terrain.grid = createGrid(65, 65, 2, -64, -64, 0);
  for (const e of entities) scene.entities[e.id] = e;
  return scene;
}

function slopeScene(entities: EntityData[], slope: number): SceneData {
  const scene = flatScene(entities);
  const grid = scene.terrain.grid!;
  for (let vx = 0; vx < grid.width; vx++) {
    for (let vz = 0; vz < grid.depth; vz++) setVertex(grid, vx, vz, (grid.originX + vx * grid.cellSize) * slope);
  }
  return scene;
}

async function makeExecutor(scene: SceneData): Promise<{
  exec: CommandExecutor;
  submit: (type: string, params: Record<string, unknown>) => Promise<void>;
  submitTx: (commands: { type: string; params: Record<string, unknown> }[]) => Promise<{ status: string; code?: string }>;
}> {
  const exec = new CommandExecutor({
    initialScene: scene,
    persistence: new MemoryPersistence(scene),
    registry: builtinRegistry(),
    initialGrants: { owner: ['scene.edit', 'scene.force-undo'] },
  });
  await exec.recover();
  let n = 0;
  const submit = async (type: string, params: Record<string, unknown>) => {
    const cmd: CommandEnvelope = { commandId: `m13-${n++}`, actor: 'owner', baseRevision: exec.revision, type, params };
    const r = await exec.submit(cmd);
    if (r.status !== 'committed') throw new Error(`${type} rejected: ${r.code} ${r.message ?? ''}`);
  };
  const submitTx = async (commands: { type: string; params: Record<string, unknown> }[]) => {
    const tx: TransactionEnvelope = {
      transactionId: `m13tx-${n++}`, actor: 'owner', baseRevision: exec.revision,
      commands: commands.map((c) => ({ commandId: `m13c-${n++}`, type: c.type, params: c.params })),
    };
    return exec.submitTransaction(tx);
  };
  return { exec, submit, submitTx };
}

describe('M13 diagnostics framework', () => {
  it('M13-T01: architecture — detectors are read-only (no store/executor access, scene untouched)', () => {
    const src = readFileSync(new URL('../src/diagnostics.ts', import.meta.url), 'utf8');
    expect(src).not.toMatch(/SceneStore|CommandExecutor|submitTransaction|MemoryPersistence/);
    expect(src).not.toMatch(/from '\.\/executor\.js'|from '\.\/store\.js'/);
    const scene = flatScene([box('crate', 0, 5, 0)]);
    const before = sceneSnapshotHash(scene);
    const jsonBefore = JSON.stringify(scene);
    diagnoseScene(scene, 7);
    expect(sceneSnapshotHash(scene)).toBe(before);
    expect(JSON.stringify(scene)).toBe(jsonBefore);
  });

  it('M13-T02: reproducible structured output — stable ids, complete fields, revision binding', () => {
    const scene = flatScene([box('crate', 0, 5, 0), box('sunk', 10, -1, 0)]);
    const a = diagnoseScene(scene, 42);
    const b = diagnoseScene(structuredClone(scene), 42);
    expect(a.resultHash).toBe(b.resultHash);
    expect(a.issues.map((i) => i.issueId)).toEqual(b.issues.map((i) => i.issueId));
    expect(a.sceneRevision).toBe(42);
    expect(a.issues.length).toBeGreaterThan(0);
    for (const issue of a.issues) {
      expect(issue.issueId).toMatch(/^m13-[0-9a-f]{10}$/);
      expect(['error', 'warning']).toContain(issue.severity);
      expect(issue.objectId).toBeTruthy();
      expect(Number.isFinite(issue.position.x)).toBe(true);
      expect(issue.rule.length).toBeGreaterThan(0);
      expect(Object.keys(issue.threshold).length).toBeGreaterThan(0);
      expect(Object.keys(issue.measured).length).toBeGreaterThan(0);
      expect(issue.certainty).toBe('deterministic');
      expect(issue.confidence).toBeGreaterThan(0);
      expect(issue.sceneRevision).toBe(42);
      expect(issue.objectVersion).toMatch(/^[0-9a-f]{16}$/);
      expect(issue.fix.description.length).toBeGreaterThan(0);
    }
    // Changed scene -> different hash.
    const moved = structuredClone(scene);
    moved.entities['crate']!.components['Transform']!['position'] = { x: 1, y: 5, z: 0 };
    expect(diagnoseScene(moved, 43).resultHash).not.toBe(a.resultHash);
  });
});

describe('M13 FLOATING / BURIED', () => {
  it('M13-T03: floating crate detected with measured gap; authorized fix grounds it', async () => {
    const scene = flatScene([box('crate', 0, 5, 0)]);
    const report = diagnoseScene(scene, 0);
    const issue = report.issues.find((i) => i.type === 'FLOATING' && i.objectId === 'crate');
    expect(issue).toBeDefined();
    expect(issue!.severity).toBe('error');
    expect(issue!.measured['gap']).toBeCloseTo(4.5, 1);
    expect(issue!.fix.autoFixable).toBe(true);

    const { exec, submitTx } = await makeExecutor(scene);
    const plan = planBatchFix(report, [issue!.issueId], exec.getState(), exec.revision);
    expect(plan.ok).toBe(true);
    const r = await submitTx(plan.commands);
    expect(r.status).toBe('committed');
    const after = diagnoseScene(exec.getState(), exec.revision);
    expect(after.issues.filter((i) => i.objectId === 'crate')).toHaveLength(0);
    const pos = exec.getState().entities['crate']!.components['Transform']!['position'] as { y: number };
    expect(pos.y).toBeCloseTo(0.5, 5);
  });

  it('M13-T04: floating false positives — support chain, bridge deck, cantilever, exemption, parent attachment', () => {
    // Support chain: crate2 rests on crate1; both lifted together.
    const chain = flatScene([box('c1', 0, 3, 0, 2), box('c2', 0, 4.5, 0, 1)]);
    const chainReport = diagnoseScene(chain, 0);
    expect(chainReport.issues.some((i) => i.type === 'FLOATING' && i.objectId === 'c1')).toBe(true);
    expect(chainReport.issues.some((i) => i.objectId === 'c2')).toBe(false);

    // Object resting on a bridge deck (bridge itself may report end issues).
    const bridgeScene = flatScene([
      entity('bridge1', {
        Transform: T(0, 0, 0),
        Bridge: { from: { x: -10, z: 0 }, to: { x: 10, z: 0 }, width: 4, deckHeight: 3, pierSpacing: 8 },
      }),
      box('onbridge', 0, 3.5, 0),
    ]);
    const bridgeReport = diagnoseScene(bridgeScene, 0);
    expect(bridgeReport.issues.some((i) => i.objectId === 'onbridge')).toBe(false);

    // Cantilever building on a slope: foundation reaches the high side.
    const cantilever = slopeScene([
      entity('house', {
        Transform: T(0, 1.8, 0),
        Building: { width: 8, depth: 6, height: 3.2, foundationDepth: 0.6, roofStyle: 'gable', wallColor: '#cbb59a', roofColor: '#7a4a35' },
      }),
    ], 0.3);
    const cantReport = diagnoseScene(cantilever, 0);
    expect(cantReport.issues.some((i) => i.objectId === 'house')).toBe(false);

    // Exempt decoration + logic entities never report floating.
    const exempt = flatScene([
      box('balloon', 0, 20, 0, 1, { tags: ['m13:exempt-floating'] }),
      entity('sun', { Transform: T(0, 40, 0), Light: { kind: 'directional', intensity: 1, color: '#ffffff' } }),
      entity('spawn', { Transform: T(5, 3, 5), PlayerStart: { yaw: 0 } }),
    ]);
    expect(diagnoseScene(exempt, 0).issues).toHaveLength(0);

    // Parent-attached child (handle embedded in a door slab).
    const door = box('door', 0, 1.5, 0, 1);
    door.components['Collider'] = { shape: 'box', size: { x: 2, y: 3, z: 0.5 }, isTrigger: false };
    const handle = box('handle', 0.8, 1.5, 0.3, 0.2, { parentId: 'door' });
    const attached = flatScene([door, handle]);
    expect(diagnoseScene(attached, 0).issues.some((i) => i.objectId === 'handle')).toBe(false);
  });

  it('M13-T05: buried box detected; fix raises it out of the terrain', async () => {
    const scene = flatScene([box('sunk', 0, -0.6, 0, 2)]);
    const report = diagnoseScene(scene, 0);
    const issue = report.issues.find((i) => i.type === 'BURIED' && i.objectId === 'sunk');
    expect(issue).toBeDefined();
    expect(issue!.measured['maxPenetration']).toBeCloseTo(1.6, 1);
    const { exec, submitTx } = await makeExecutor(scene);
    const plan = planBatchFix(report, [issue!.issueId], exec.getState(), exec.revision);
    expect((await submitTx(plan.commands)).status).toBe('committed');
    expect(diagnoseScene(exec.getState(), exec.revision).issues.filter((i) => i.objectId === 'sunk')).toHaveLength(0);
  });

  it('M13-T06: buried false positives — slope placement, rock sink allowance, building foundation', () => {
    // Box center-placed on a 40% slope: uphill samples penetrate slightly
    // but below the sample-fraction gate.
    const slope = slopeScene([box('slopebox', 0, 0.5, 0, 1)], 0.4);
    expect(diagnoseScene(slope, 0).issues.some((i) => i.objectId === 'slopebox')).toBe(false);

    // Rock sunk 0.2m within its 0.25 allowance.
    const rock = flatScene([
      entity('rock1', {
        Transform: T(0, 0.28, 0),
        MeshRenderer: { mesh: { assetId: '' }, primitive: 'rock', material: 'default' },
      }),
    ]);
    expect(diagnoseScene(rock, 0).issues.some((i) => i.objectId === 'rock1')).toBe(false);

    // Building foundation sunk 0.6m by design.
    const house = flatScene([
      entity('house', {
        Transform: T(0, 0, 0),
        Building: { width: 6, depth: 5, height: 3.2, foundationDepth: 0.6, roofStyle: 'gable', wallColor: '#cbb59a', roofColor: '#7a4a35' },
      }),
    ]);
    expect(diagnoseScene(house, 0).issues.some((i) => i.objectId === 'house')).toBe(false);
  });
});

describe('M13 roads & bridges', () => {
  it('M13-T07: disconnected roads detected; connector fix joins the network', async () => {
    const scene = flatScene([]);
    const { exec, submit, submitTx } = await makeExecutor(scene);
    await submit('world.buildRoad', { entityId: 'roadA', points: [{ x: -40, z: 0 }, { x: 0, z: 0 }], width: 4 });
    await submit('world.buildRoad', { entityId: 'roadB', points: [{ x: 20, z: 0 }, { x: 40, z: 0 }], width: 4 });
    const report = diagnoseScene(exec.getState(), exec.revision);
    const issue = report.issues.find((i) => i.type === 'ROAD_DISCONNECTED');
    expect(issue).toBeDefined();
    expect(issue!.measured['gapDistance']).toBeGreaterThan(15);
    expect(issue!.fix.autoFixable).toBe(true);
    const plan = planBatchFix(report, [issue!.issueId], exec.getState(), exec.revision);
    expect((await submitTx(plan.commands)).status).toBe('committed');
    const after = diagnoseScene(exec.getState(), exec.revision);
    expect(after.issues.some((i) => i.type === 'ROAD_DISCONNECTED')).toBe(false);
  });

  it('M13-T07b: joined roads and bridge-joined roads report no disconnect', async () => {
    const scene = flatScene([]);
    const { exec, submit } = await makeExecutor(scene);
    await submit('world.buildRoad', { entityId: 'roadA', points: [{ x: -40, z: 0 }, { x: 0, z: 0 }], width: 4 });
    await submit('world.buildRoad', { entityId: 'roadB', points: [{ x: 0, z: 0 }, { x: 40, z: 0 }], width: 4 });
    expect(diagnoseScene(exec.getState(), exec.revision).issues.some((i) => i.type === 'ROAD_DISCONNECTED')).toBe(false);

    // Roads joined only through a bridge still form one network.
    const scene2 = flatScene([]);
    const e2 = await makeExecutor(scene2);
    await e2.submit('world.buildRoad', { entityId: 'west', points: [{ x: -40, z: 0 }, { x: -10, z: 0 }], width: 4 });
    await e2.submit('world.buildRoad', { entityId: 'east', points: [{ x: 10, z: 0 }, { x: 40, z: 0 }], width: 4 });
    await e2.submit('world.buildBridge', { entityId: 'span', from: { x: -10, z: 0 }, to: { x: 10, z: 0 }, width: 4 });
    const report2 = diagnoseScene(e2.exec.getState(), e2.exec.revision);
    expect(report2.issues.some((i) => i.type === 'ROAD_DISCONNECTED')).toBe(false);
    expect(report2.issues.some((i) => i.type.startsWith('BRIDGE'))).toBe(false);
  });

  it('M13-T08: bridge moved off the road network detected; snapped rebuild reconnects', async () => {
    const scene = flatScene([]);
    const { exec, submit, submitTx } = await makeExecutor(scene);
    await submit('world.buildRoad', { entityId: 'west', points: [{ x: -40, z: 0 }, { x: -10, z: 0 }], width: 4 });
    await submit('world.buildRoad', { entityId: 'east', points: [{ x: 10, z: 0 }, { x: 40, z: 0 }], width: 4 });
    await submit('world.buildBridge', { entityId: 'span', from: { x: -10, z: 0 }, to: { x: 10, z: 0 }, width: 4 });
    // Gizmo-style move: shift bridge geometry 25m north.
    await submit('component.set', {
      entityId: 'span', componentType: 'Bridge',
      fields: { from: { x: -10, z: 25 }, to: { x: 10, z: 25 } },
    });
    const report = diagnoseScene(exec.getState(), exec.revision);
    const issue = report.issues.find((i) => i.type === 'BRIDGE_DISCONNECTED' && i.objectId === 'span');
    expect(issue).toBeDefined();
    const plan = planBatchFix(report, report.issues.filter((i) => i.objectId === 'span').map((i) => i.issueId), exec.getState(), exec.revision);
    expect(plan.ok).toBe(true);
    expect((await submitTx(plan.commands)).status).toBe('committed');
    const after = diagnoseScene(exec.getState(), exec.revision);
    expect(after.issues.some((i) => i.type.startsWith('BRIDGE'))).toBe(false);
  });

  it('M13-T08b: bridge end floating above terrain detected deterministically', () => {
    const scene = flatScene([
      entity('bridge1', {
        Transform: T(0, 0, 0),
        Bridge: { from: { x: -10, z: 0 }, to: { x: 10, z: 0 }, width: 4, deckHeight: 5, pierSpacing: 8 },
      }),
    ]);
    const report = diagnoseScene(scene, 0);
    const issue = report.issues.find((i) => i.type === 'BRIDGE_END_FLOATING');
    expect(issue).toBeDefined();
    expect(issue!.measured['drop']).toBeCloseTo(5, 1);
  });
});

describe('M13 OUT_OF_BOUNDS', () => {
  it('M13-T09: center-out is error, crossing is warning, exact boundary is legal; clamp fix works', async () => {
    const scene = flatScene([
      box('outside', 70, 0.5, 0, 1),
      box('crossing', 63.5, 0.5, 0, 2),
      box('edge', 63, 1, 10, 2),
    ]);
    const report = diagnoseScene(scene, 0);
    const outside = report.issues.find((i) => i.type === 'OUT_OF_BOUNDS' && i.objectId === 'outside');
    const crossing = report.issues.find((i) => i.type === 'OUT_OF_BOUNDS' && i.objectId === 'crossing');
    expect(outside?.severity).toBe('error');
    expect(crossing?.severity).toBe('warning');
    expect(report.issues.some((i) => i.objectId === 'edge')).toBe(false);

    const { exec, submitTx } = await makeExecutor(scene);
    const plan = planBatchFix(report, [outside!.issueId, crossing!.issueId], exec.getState(), exec.revision);
    expect(plan.accepted).toHaveLength(2);
    expect((await submitTx(plan.commands)).status).toBe('committed');
    const after = diagnoseScene(exec.getState(), exec.revision);
    expect(after.issues.some((i) => i.type === 'OUT_OF_BOUNDS')).toBe(false);
  });
});

describe('M13 fix authorization & transactions', () => {
  it('M13-T10: detection and planning alone modify nothing (zero commands, hash stable)', async () => {
    const scene = flatScene([box('crate', 0, 5, 0), box('sunk', 10, -1, 0)]);
    const { exec } = await makeExecutor(scene);
    const hashBefore = exec.getStateHash();
    const revBefore = exec.revision;
    const report = diagnoseScene(exec.getState(), exec.revision);
    const plan = planBatchFix(report, report.issues.map((i) => i.issueId), exec.getState(), exec.revision);
    expect(plan.commands.length).toBeGreaterThan(0); // a draft exists...
    expect(exec.getStateHash()).toBe(hashBefore); // ...but nothing executed
    expect(exec.revision).toBe(revBefore);
    const empty = planBatchFix(report, [], exec.getState(), exec.revision);
    expect(empty.commands).toHaveLength(0);
    expect(empty.ok).toBe(false);
  });

  it('M13-T11: locked objects rejected by planner and by M0 atomically; Undo restores', async () => {
    const locked = box('lockedCrate', 10, 5, 0, 1, { locked: true });
    const scene = flatScene([box('freeCrate', 0, 5, 0), locked]);
    const { exec, submitTx } = await makeExecutor(scene);
    const report = diagnoseScene(exec.getState(), exec.revision);
    const free = report.issues.find((i) => i.objectId === 'freeCrate')!;
    const lock = report.issues.find((i) => i.objectId === 'lockedCrate')!;
    const plan = planBatchFix(report, [free.issueId, lock.issueId], exec.getState(), exec.revision);
    expect(plan.accepted).toEqual([free.issueId]);
    expect(plan.rejected).toEqual([expect.objectContaining({ issueId: lock.issueId, code: 'LOCKED' })]);

    // Defense in depth: even a hand-built transaction containing a locked
    // fix is rejected by M0 as a whole (no partial application).
    const hashBefore = exec.getStateHash();
    const evil = await submitTx([...plan.commands, ...lock.fix.commands]);
    expect(evil.status).toBe('rejected');
    expect(exec.getStateHash()).toBe(hashBefore);

    // Authorized batch commits as ONE transaction; one Undo restores all.
    const revBefore = exec.revision;
    expect((await submitTx(plan.commands)).status).toBe('committed');
    expect(exec.revision).toBe(revBefore + 1);
    expect(diagnoseScene(exec.getState(), exec.revision).issues.some((i) => i.objectId === 'freeCrate')).toBe(false);
    const undo = await exec.undo('owner');
    expect(undo.status).toBe('committed');
    expect(diagnoseScene(exec.getState(), exec.revision).issues.some((i) => i.objectId === 'freeCrate' && i.type === 'FLOATING')).toBe(true);
  });

  it('M13-T12: stale diagnosis and stale object are rejected, never executed', async () => {
    const scene = flatScene([box('crate', 0, 5, 0)]);
    const { exec, submit } = await makeExecutor(scene);
    const report = diagnoseScene(exec.getState(), exec.revision);
    const issue = report.issues[0]!;
    await submit('component.set', { entityId: 'crate', componentType: 'Transform', fields: { position: { x: 2, y: 5, z: 0 } } });
    const stale = planBatchFix(report, [issue.issueId], exec.getState(), exec.revision);
    expect(stale.ok).toBe(false);
    expect(stale.rejected[0]?.code).toBe('STALE_DIAGNOSIS');
    expect(stale.commands).toHaveLength(0);
    // Same revision number but swapped object content -> STALE_OBJECT.
    const report2 = diagnoseScene(exec.getState(), exec.revision);
    const swapped = exec.getState();
    swapped.entities['crate']!.components['Transform']!['position'] = { x: 3, y: 5, z: 0 };
    const staleObj = planBatchFix(report2, [report2.issues[0]!.issueId], swapped, exec.revision);
    expect(staleObj.rejected[0]?.code).toBe('STALE_OBJECT');
    // Missing object.
    const missing = exec.getState();
    delete missing.entities['crate'];
    const missPlan = planBatchFix(report2, [report2.issues[0]!.issueId], missing, exec.revision);
    expect(missPlan.rejected[0]?.code).toBe('OBJECT_MISSING');
  });

  it('M13-T13: same-object fixes merge into one command (floating + out-of-bounds)', async () => {
    const scene = flatScene([box('stray', 70, 6, 0, 1)]);
    const { exec, submitTx } = await makeExecutor(scene);
    const report = diagnoseScene(exec.getState(), exec.revision);
    const ids = report.issues.filter((i) => i.objectId === 'stray').map((i) => i.issueId);
    expect(ids.length).toBe(2);
    const plan = planBatchFix(report, ids, exec.getState(), exec.revision);
    expect(plan.commands).toHaveLength(1);
    expect(plan.accepted).toHaveLength(2);
    expect((await submitTx(plan.commands)).status).toBe('committed');
    expect(diagnoseScene(exec.getState(), exec.revision).issues.some((i) => i.objectId === 'stray')).toBe(false);
  });
});

describe('M13 explanation layer', () => {
  it('M13-T14: template explanations cite only measured numbers; invented numbers are caught; LLM layer refuses without credentials', () => {
    const scene = flatScene([box('crate', 0, 5, 0), box('sunk', 10, -1, 0), box('out', 70, 0.5, 0)]);
    const report = diagnoseScene(scene, 0);
    expect(report.issues.length).toBeGreaterThanOrEqual(3);
    for (const issue of report.issues) {
      const text = templateExplainer.explain(issue);
      const check = validateExplanationNumbers(text, issue);
      expect(check.ok, `${issue.type}: invented ${check.invented.join(',')}`).toBe(true);
    }
    const issue = report.issues[0]!;
    const forged = validateExplanationNumbers('对象在 999.99 米高空，坐标 12345', issue);
    expect(forged.ok).toBe(false);
    expect(forged.invented.length).toBeGreaterThan(0);
    expect(() => new LlmExplainer().explain(issue)).toThrow(/PARTIALLY VERIFIED/);
  });

  it('M13-T15: clean built scene produces zero issues (false-positive gate)', async () => {
    const scene = flatScene([]);
    const { exec, submit } = await makeExecutor(scene);
    await submit('world.buildRoad', { entityId: 'roadA', points: [{ x: -40, z: 0 }, { x: 0, z: 0 }], width: 4 });
    await submit('world.buildRoad', { entityId: 'roadB', points: [{ x: 0, z: 0 }, { x: 40, z: 0 }], width: 4 });
    await submit('world.placeBuilding', { entityId: 'house', x: 15, z: 15, rotationY: 20, width: 7, depth: 6, height: 3.4 });
    await submit('entity.create', { entityId: 'crate', name: 'Crate' });
    await submit('component.set', { entityId: 'crate', componentType: 'Transform', fields: { position: { x: -10, y: 0.5, z: 10 } } });
    await submit('component.set', { entityId: 'crate', componentType: 'Collider', fields: { shape: 'box', size: { x: 1, y: 1, z: 1 }, isTrigger: false } });
    await submit('component.set', { entityId: 'crate', componentType: 'MeshRenderer', fields: { mesh: { assetId: '' }, primitive: 'box', material: 'default' } });
    await submit('entity.create', { entityId: 'edgeCrate', name: 'Edge Crate' });
    await submit('component.set', { entityId: 'edgeCrate', componentType: 'Transform', fields: { position: { x: 63, y: 1, z: -20 } } });
    await submit('component.set', { entityId: 'edgeCrate', componentType: 'Collider', fields: { shape: 'box', size: { x: 2, y: 2, z: 2 }, isTrigger: false } });
    const report = diagnoseScene(exec.getState(), exec.revision);
    expect(report.issues).toEqual([]);
  });
});
