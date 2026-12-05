// M32 QA detectors verification: six detector classes, each with
// negative (clean -> zero), positive (planted defect -> detected),
// boundary and incomplete-input cases; reproducibility bindings;
// read-only guarantee; authorized repair through M13/M0 path.
import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import {
  CommandExecutor, MemoryPersistence, builtinRegistry, emptyScene,
  createGrid, setVertex, diagnoseQa, diagnoseScene, qaReportAsDiagnosticReport, planBatchFix,
  sceneSnapshotHash, QA_DETECTOR_VERSION,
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

function flatScene(entities: EntityData[]): SceneData {
  const scene = emptyScene('m32-test', 'M32');
  scene.terrain.grid = createGrid(65, 65, 2, -64, -64, 0);
  for (const e of entities) scene.entities[e.id] = e;
  return scene;
}

function spawn(x = 0, z = 0, y = 0): EntityData {
  return entity('spawn', { Transform: T(x, y, z), PlayerStart: { yaw: 0 } });
}

async function makeExecutor(scene: SceneData) {
  const exec = new CommandExecutor({
    initialScene: scene,
    persistence: new MemoryPersistence(scene),
    registry: builtinRegistry(),
    initialGrants: { owner: ['scene.edit', 'scene.force-undo'] },
  });
  await exec.recover();
  let n = 0;
  const submitTx = async (commands: { type: string; params: Record<string, unknown> }[]) => {
    const tx: TransactionEnvelope = {
      transactionId: `m32tx-${n++}`, actor: 'owner', baseRevision: exec.revision,
      commands: commands.map((c) => ({ commandId: `m32c-${n++}`, type: c.type, params: c.params })),
    };
    return exec.submitTransaction(tx);
  };
  const submit = async (type: string, params: Record<string, unknown>) => {
    const cmd: CommandEnvelope = { commandId: `m32-${n++}`, actor: 'owner', baseRevision: exec.revision, type, params };
    return exec.submit(cmd);
  };
  return { exec, submitTx, submit };
}

describe('M32 QA framework', () => {
  it('M32-T01: architecture — QA detectors are read-only (no store/executor access, scene untouched)', () => {
    const src = readFileSync(new URL('../src/qa-detectors.ts', import.meta.url), 'utf8');
    expect(src).not.toMatch(/SceneStore|CommandExecutor|submitTransaction|MemoryPersistence/);
    expect(src).not.toMatch(/from '\.\/executor\.js'|from '\.\/store\.js'|from '\.\/wal\.js'/);
    const scene = flatScene([spawn(), box('a', 0, 0.5, 5), box('b', 0.3, 0.5, 5)]);
    const before = JSON.stringify(scene);
    diagnoseQa(scene, 3, { assetIndex: [], knownSceneIds: [] });
    expect(JSON.stringify(scene)).toBe(before);
  });

  it('M32-T02: reproducibility bindings — same inputs same hash; bindings complete; config change attributable', () => {
    const scene = flatScene([spawn(), box('a', 0, 0.5, 5), box('b', 0.3, 0.5, 5)]);
    const a = diagnoseQa(scene, 9, { assetIndex: [], environmentFingerprint: 'env-test-1' });
    const b = diagnoseQa(structuredClone(scene), 9, { assetIndex: [], environmentFingerprint: 'env-test-1' });
    expect(a.reportHash).toBe(b.reportHash);
    expect(a.sceneHash).toBe(sceneSnapshotHash(scene));
    expect(a.detectorVersion).toBe(QA_DETECTOR_VERSION);
    expect(a.rulesVersion.length).toBeGreaterThan(0);
    expect(a.environmentFingerprint).toBe('env-test-1');
    expect(a.sceneRevision).toBe(9);
    for (const issue of a.issues) {
      expect(issue.detectorClass).toBeTruthy();
      expect(issue.detectorVersion).toBe(QA_DETECTOR_VERSION);
      expect(issue.objectVersion).toMatch(/^[0-9a-f]{16}$/);
      expect(issue.sceneRevision).toBe(9);
    }
    // Threshold change removes the finding and changes the hash (attributable).
    const c = diagnoseQa(scene, 9, { assetIndex: [] }, { collisionPenetration: 5 });
    expect(c.issues.filter((i) => i.type === 'COLLISION_INTERPENETRATION')).toHaveLength(0);
    expect(c.reportHash).not.toBe(a.reportHash);
  });
});

describe('M32 collision detector', () => {
  it('M32-T10 negative: separated + resting-contact + parent-child scenes produce zero issues', () => {
    const scene = flatScene([
      spawn(),
      box('a', 0, 0.5, 5), box('b', 5, 0.5, 5),
      box('base', -5, 0.5, 5), box('top', -5, 1.45, 5), // resting: vertical overlap 0.05 <= contactTol
      box('parent', 10, 0.5, 5),
      entity('child', { Transform: T(0, 0.4, 0), Collider: { shape: 'box', size: { x: 0.5, y: 0.5, z: 0.5 }, isTrigger: false } }, { parentId: 'parent' }),
    ]);
    const r = diagnoseQa(scene, 1, { assetIndex: [] });
    expect(r.issues.filter((i) => i.detectorClass === 'collision')).toHaveLength(0);
  });

  it('M32-T11 positive: interpenetrating pair detected with measured penetration; fix separates', () => {
    const scene = flatScene([spawn(), box('a', 0, 0.5, 5), box('b', 0.4, 0.5, 5)]);
    const r = diagnoseQa(scene, 1, { assetIndex: [] });
    const issues = r.issues.filter((i) => i.type === 'COLLISION_INTERPENETRATION');
    expect(issues).toHaveLength(1);
    expect(issues[0]!.measured['penetration']).toBeCloseTo(0.6, 3);
    expect(issues[0]!.fix.autoFixable).toBe(true);
    expect(issues[0]!.objectId).toBe('b'); // deterministic mover: later id
  });

  it('M32-T12 boundary: penetration exactly at threshold is legal; just above is an issue', () => {
    // overlapX = 1 - dx; threshold 0.15 -> dx=0.85 gives penetration 0.15 (legal), dx=0.84 -> 0.16 (issue)
    const at = flatScene([spawn(), box('a', 0, 0.5, 5), box('b', 0.85, 0.5, 5)]);
    expect(diagnoseQa(at, 1, { assetIndex: [] }).issues.filter((i) => i.detectorClass === 'collision')).toHaveLength(0);
    const over = flatScene([spawn(), box('a', 0, 0.5, 5), box('b', 0.84, 0.5, 5)]);
    expect(diagnoseQa(over, 1, { assetIndex: [] }).issues.filter((i) => i.detectorClass === 'collision')).toHaveLength(1);
  });

  it('GUIDE-FIX-02: collision fix separates horizontally (never lifts), so the diagnose-repair loop converges instead of oscillating with FLOATING/BURIED', async () => {
    // b overlaps a mostly vertically: oy=0.2 is the min axis, so the old
    // min-axis fix lifted b +0.22m; the geometry fix then re-grounded it
    // back into the pair forever (observed on generated vegetation).
    const scene = flatScene([spawn(), box('a', 0, 0.5, 5), box('b', 0.2, 1.3, 5)]);
    const r = diagnoseQa(scene, 1, { assetIndex: [] });
    const issue = r.issues.find((i) => i.type === 'COLLISION_INTERPENETRATION')!;
    expect(issue).toBeDefined();
    expect(issue.objectId).toBe('b');
    expect(issue.fix.targetPosition!.y).toBeCloseTo(1.3, 5); // no vertical move
    expect(issue.fix.targetPosition!.x).toBeGreaterThan(0.2); // separated along +x

    const { exec, submitTx } = await makeExecutor(scene);
    let rounds = 0;
    for (;;) {
      const geo = diagnoseScene(exec.getState(), exec.revision);
      const qa = diagnoseQa(exec.getState(), exec.revision, { assetIndex: [] });
      // Track the two fault classes at any severity (penetration 0.2m is a warning).
      const geoBad = geo.issues.filter((i) => i.type === 'FLOATING' || i.type === 'BURIED');
      const qaBad = qa.issues.filter((i) => i.type === 'COLLISION_INTERPENETRATION');
      if (geoBad.length + qaBad.length === 0) break;
      rounds++;
      expect(rounds).toBeLessThanOrEqual(3);
      const commands: { type: string; params: Record<string, unknown> }[] = [];
      if (geoBad.length) commands.push(...planBatchFix(geo, geoBad.map((i) => i.issueId), exec.getState(), exec.revision).commands);
      if (qaBad.length) commands.push(...planBatchFix(qaReportAsDiagnosticReport(qa), qaBad.map((i) => i.issueId), exec.getState(), exec.revision).commands);
      const tx = await submitTx(commands);
      expect(tx.status).toBe('committed');
    }
    expect(rounds).toBeGreaterThanOrEqual(1);
  });

  it('M32-T13 incomplete: entities without bounds are skipped, no crash, no fabricated findings', () => {
    const scene = flatScene([spawn(), entity('ghost', { Transform: T(0, 0, 5) }), entity('ghost2', { Transform: T(0, 0, 5) })]);
    const r = diagnoseQa(scene, 1, { assetIndex: [] });
    expect(r.issues.filter((i) => i.detectorClass === 'collision')).toHaveLength(0);
    expect(r.checked.collision).toBe(0);
  });
});

describe('M32 navigation detector', () => {
  function walledScene(itemX: number): SceneData {
    const entities: EntityData[] = [spawn(-10, 0)];
    // Solid wall of touching tall boxes at x=0 spanning z -63..63;
    // gap variant (itemX<0) leaves a 6m opening at z in [9,15].
    for (let z = -63; z <= 63; z += 3) {
      if (itemX < 0 && z >= 9 && z <= 15) continue; // gap variant
      entities.push(box(`wall${z}`, 0, 1.5, z, 3));
    }
    entities.push(entity('gem', { Transform: T(itemX, 0.5, 0), Item: { itemId: 'gem', displayName: 'Gem' }, MeshRenderer: { mesh: { assetId: '' }, primitive: 'crystal', material: 'default' } }));
    return flatScene(entities);
  }

  it('M32-T20 negative: item reachable through wall gap -> zero nav issues', () => {
    const r = diagnoseQa(walledScene(-5), 1, { assetIndex: [] });
    expect(r.issues.filter((i) => i.detectorClass === 'navigation')).toHaveLength(0);
  });

  it('M32-T21 positive: item sealed behind full wall -> NAV_UNREACHABLE with distance + fix', () => {
    const r = diagnoseQa(walledScene(10), 1, { assetIndex: [] });
    const issues = r.issues.filter((i) => i.type === 'NAV_UNREACHABLE');
    expect(issues).toHaveLength(1);
    expect(issues[0]!.objectId).toBe('gem');
    expect(issues[0]!.measured['distanceToReachable']).toBeGreaterThan(2.5);
    expect(issues[0]!.fix.autoFixable).toBe(true);
  });

  it('M32-T22 boundary: item within reach radius of reachable cell is legal; patrol point unreachable detected', () => {
    const scene = walledScene(10);
    // Move gem just inside reach of the wall's reachable side: x=1.5 is 1.5m from wall cell edge... place at x=-2 (reachable side)
    scene.entities['gem']!.components['Transform'] = T(-2, 0.5, 0);
    scene.entities['npc1'] = entity('npc1', {
      Transform: T(-10, 0, 5),
      Npc: { behavior: 'patrol', speed: 2, senseRange: 12, patrolPoints: [{ x: -12, z: 5 }, { x: 20, z: 5 }], displayName: 'Guard' },
    });
    const r = diagnoseQa(scene, 1, { assetIndex: [] });
    const issues = r.issues.filter((i) => i.type === 'NAV_UNREACHABLE');
    expect(issues).toHaveLength(1);
    expect(issues[0]!.objectId).toBe('npc1');
    expect(issues[0]!.evidence).toContain('patrol point 1');
  });

  // FID-01 (judge finding 2026-12-05): bridge-deck cells must respect
  // blocking entities standing on the deck. River channel (height -3,
  // water surface -0.5) crossed only by a bridge at deckHeight 0.
  function bridgeScene(gate: 'closed' | 'open' | 'none', deco?: 'low' | 'pole'): SceneData {
    const scene = flatScene([spawn(-20, 0)]);
    const g = scene.terrain.grid!;
    for (let z = 0; z < g.depth; z++) for (let x = 0; x < g.width; x++) {
      const wx = g.originX + x * g.cellSize;
      if (Math.abs(wx) <= 4) setVertex(g, x, z, -3);
    }
    scene.entities['river'] = entity('river', { Transform: T(0, -0.5, 0), WaterBody: { radius: 9, waterLevel: -0.5 } });
    scene.entities['bridge'] = entity('bridge', {
      Transform: T(0, 0, 0),
      Bridge: { from: { x: -10, z: 0 }, to: { x: 10, z: 0 }, width: 4, deckHeight: 0, pierSpacing: 8 },
    });
    scene.entities['gem'] = entity('gem', { Transform: T(20, 0.5, 0), Item: { itemId: 'gem', displayName: 'Gem' } });
    if (gate !== 'none') {
      const gateY = gate === 'closed' ? 1.5 : 4.5; // open: bounds 3..6, above deck+0.6 band
      scene.entities['gate'] = entity('gate', {
        Transform: T(0, gateY, 0),
        Collider: { shape: 'box', size: { x: 1, y: 3, z: 5 }, isTrigger: false },
        MeshRenderer: { mesh: { assetId: '' }, primitive: 'box', material: 'default' },
      });
    }
    if (deco === 'low') {
      scene.entities['deco'] = entity('deco', {
        Transform: T(0, 0.25, 1),
        Collider: { shape: 'box', size: { x: 1, y: 0.5, z: 1 }, isTrigger: false },
        MeshRenderer: { mesh: { assetId: '' }, primitive: 'box', material: 'default' },
      });
    }
    if (deco === 'pole') {
      scene.entities['deco'] = entity('deco', {
        Transform: T(0, 1.5, 1.5),
        Collider: { shape: 'box', size: { x: 0.4, y: 3, z: 0.4 }, isTrigger: false },
        MeshRenderer: { mesh: { assetId: '' }, primitive: 'box', material: 'default' },
      });
    }
    return scene;
  }

  it('FID-01a: bridge without gate -> item across river reachable (deck still unblocks water)', () => {
    const r = diagnoseQa(bridgeScene('none'), 1, { assetIndex: [] });
    expect(r.issues.filter((i) => i.detectorClass === 'navigation')).toHaveLength(0);
  });

  it('FID-01b: closed gate on bridge -> NAV_UNREACHABLE for the item beyond', () => {
    const r = diagnoseQa(bridgeScene('closed'), 1, { assetIndex: [] });
    const issues = r.issues.filter((i) => i.type === 'NAV_UNREACHABLE');
    expect(issues.length).toBeGreaterThanOrEqual(1);
    expect(issues.some((i) => i.objectId === 'gem')).toBe(true);
  });

  it('FID-01c: open (raised) gate on bridge -> no nav finding', () => {
    const r = diagnoseQa(bridgeScene('open'), 1, { assetIndex: [] });
    expect(r.issues.filter((i) => i.detectorClass === 'navigation')).toHaveLength(0);
  });

  it('FID-01d FP guard: low decorative prop on deck (top within obstacle threshold) stays clear', () => {
    const r = diagnoseQa(bridgeScene('none', 'low'), 1, { assetIndex: [] });
    expect(r.issues.filter((i) => i.detectorClass === 'navigation')).toHaveLength(0);
  });

  it('FID-01e FP guard: narrow tall prop on deck blocks its cell but path goes around -> no finding', () => {
    const r = diagnoseQa(bridgeScene('none', 'pole'), 1, { assetIndex: [] });
    expect(r.issues.filter((i) => i.detectorClass === 'navigation')).toHaveLength(0);
  });

  it('M32-T23 incomplete: no PlayerStart -> navigation skipped explicitly', () => {
    const scene = flatScene([entity('gem', { Transform: T(0, 0.5, 0), Item: { itemId: 'gem', displayName: 'Gem' } })]);
    const r = diagnoseQa(scene, 1, { assetIndex: [] });
    expect(r.skipped.some((s) => s.detectorClass === 'navigation')).toBe(true);
    expect(r.issues.filter((i) => i.detectorClass === 'navigation')).toHaveLength(0);
  });

  it('GUIDE-FIX-03: reach-quest fix moves the target (not the quest holder); patrol-point fix rewrites patrolPoints through the planner', async () => {
    const entities: EntityData[] = [spawn(-10, 0)];
    for (let z = -63; z <= 63; z += 3) entities.push(box(`wall${z}`, 0, 1.5, z, 3));
    entities.push(box('beacon', 10, 0.5, 0));
    entities.push(entity('beacon-quest', {
      Transform: T(-5, 0, 0),
      Quest: { questId: 'beacon-reach', title: 'Reach', objectiveKind: 'reach', targetId: 'beacon', count: 1, rewardItemId: '' },
    }));
    entities.push(entity('guard', {
      Transform: T(-5, 0.9, 5),
      Npc: { displayName: 'Guard', behavior: 'patrol', speed: 1.7, senseRange: 7, patrolPoints: [{ x: -5, z: 5 }, { x: 10, z: 5 }] },
      Collider: { shape: 'box', size: { x: 0.7, y: 1.8, z: 0.7 }, offset: { x: 0, y: 0.9, z: 0 }, isTrigger: false },
    }));
    const scene = flatScene(entities);
    const { exec, submitTx } = await makeExecutor(scene);
    const qa = diagnoseQa(exec.getState(), exec.revision, { assetIndex: [] });
    const nav = qa.issues.filter((i) => i.type === 'NAV_UNREACHABLE');
    expect(nav).toHaveLength(2);
    const reachIssue = nav.find((i) => i.objectId === 'beacon')!;
    expect(reachIssue).toBeDefined();
    expect(reachIssue.relatedIds).toContain('beacon-quest');
    const patrolIssue = nav.find((i) => i.objectId === 'guard')!;
    expect(patrolIssue).toBeDefined();

    const plan = planBatchFix(qaReportAsDiagnosticReport(qa), nav.map((i) => i.issueId), exec.getState(), exec.revision);
    expect(plan.ok).toBe(true);
    const tx = await submitTx(plan.commands);
    expect(tx.status).toBe('committed');

    const after = exec.getState();
    const beaconPos = after.entities['beacon']!.components['Transform']!['position'] as { x: number };
    expect(beaconPos.x).toBeLessThan(0); // target relocated to the reachable side
    const questPos = after.entities['beacon-quest']!.components['Transform']!['position'] as { x: number };
    expect(questPos.x).toBe(-5); // quest holder untouched
    const pts = after.entities['guard']!.components['Npc']!['patrolPoints'] as { x: number; z: number }[];
    expect(pts[1]!.x).toBeLessThan(0); // patrol point rewritten, not dropped

    const qaAfter = diagnoseQa(after, exec.revision, { assetIndex: [] });
    expect(qaAfter.issues.filter((i) => i.type === 'NAV_UNREACHABLE')).toHaveLength(0);
  });
});

describe('M32 asset detector', () => {
  function assetScene(assetId: string): SceneData {
    return flatScene([
      spawn(),
      entity('prop', {
        Transform: T(0, 0.5, 5),
        MeshRenderer: { mesh: { assetId }, primitive: '', material: 'default' },
      }),
    ]);
  }

  it('M32-T30 negative: resolvable commercial asset -> zero issues', () => {
    const r = diagnoseQa(assetScene('chair-1'), 1, { assetIndex: [{ assetId: 'chair-1', licenseStatus: 'commercial' }], commercialMode: true });
    expect(r.issues.filter((i) => i.detectorClass === 'asset')).toHaveLength(0);
  });

  it('M32-T31 positive: missing ref + quarantined in commercial mode detected', () => {
    const missing = diagnoseQa(assetScene('gone-1'), 1, { assetIndex: [{ assetId: 'chair-1', licenseStatus: 'commercial' }] });
    expect(missing.issues.filter((i) => i.type === 'ASSET_REF_MISSING')).toHaveLength(1);
    const blocked = diagnoseQa(assetScene('chair-1'), 1, { assetIndex: [{ assetId: 'chair-1', licenseStatus: 'quarantined' }], commercialMode: true });
    const bi = blocked.issues.filter((i) => i.type === 'ASSET_LICENSE_BLOCKED');
    expect(bi).toHaveLength(1);
    expect(bi[0]!.severity).toBe('error');
  });

  it('M32-T32 boundary: noncommercial asset warns only in commercial mode; empty assetId (primitive) ignored', () => {
    const nc = diagnoseQa(assetScene('chair-1'), 1, { assetIndex: [{ assetId: 'chair-1', licenseStatus: 'noncommercial' }], commercialMode: false });
    expect(nc.issues.filter((i) => i.detectorClass === 'asset')).toHaveLength(0);
    const prim = diagnoseQa(flatScene([spawn(), box('b', 0, 0.5, 5)]), 1, { assetIndex: [] });
    expect(prim.issues.filter((i) => i.detectorClass === 'asset')).toHaveLength(0);
  });

  it('M32-T33 incomplete: no asset index -> skipped explicitly, no findings', () => {
    const r = diagnoseQa(assetScene('chair-1'), 1, {});
    expect(r.skipped.some((s) => s.detectorClass === 'asset')).toBe(true);
    expect(r.issues.filter((i) => i.detectorClass === 'asset')).toHaveLength(0);
  });
});

describe('M32 flow detector', () => {
  it('M32-T40 negative: satisfiable quest chain + valid switch -> zero flow issues', () => {
    const scene = flatScene([
      spawn(),
      entity('gem1', { Transform: T(2, 0.5, 0), Item: { itemId: 'gem', displayName: 'Gem' } }),
      entity('gem2', { Transform: T(4, 0.5, 0), Item: { itemId: 'gem', displayName: 'Gem' } }),
      entity('q1', { Transform: T(0, 0, 5), Quest: { questId: 'collect-gems', title: 'Collect gems', objectiveKind: 'collect', targetId: 'gem', count: 2, rewardItemId: 'coin' } }),
      entity('gate', { Transform: T(8, 0, 0), Trigger: { action: 'sceneSwitch', message: '', questId: '', targetScene: 'scene2', radius: 3, once: true } }),
    ]);
    const r = diagnoseQa(scene, 1, { assetIndex: [], knownSceneIds: ['scene2'] });
    expect(r.issues.filter((i) => i.detectorClass === 'flow')).toHaveLength(0);
  });

  it('M32-T41 positive: insufficient supply, self-reward cycle, empty switch, unknown quest ref', () => {
    const scene = flatScene([
      spawn(),
      entity('gem1', { Transform: T(2, 0.5, 0), Item: { itemId: 'gem', displayName: 'Gem' } }),
      entity('q1', { Transform: T(0, 0, 5), Quest: { questId: 'need-gems', title: 'Need gems', objectiveKind: 'collect', targetId: 'gem', count: 3, rewardItemId: 'coin' } }),
      entity('q2', { Transform: T(0, 0, 8), Quest: { questId: 'loop', title: 'Loop', objectiveKind: 'collect', targetId: 'orb', count: 1, rewardItemId: 'orb' } }),
      entity('gate', { Transform: T(8, 0, 0), Trigger: { action: 'sceneSwitch', message: '', questId: '', targetScene: '', radius: 3, once: true } }),
      entity('fin', { Transform: T(-8, 0, 0), Trigger: { action: 'questComplete', message: '', questId: 'nope', targetScene: '', radius: 3, once: true } }),
    ]);
    const r = diagnoseQa(scene, 1, { assetIndex: [], knownSceneIds: ['scene2'] });
    const types = r.issues.filter((i) => i.detectorClass === 'flow').map((i) => i.type).sort();
    expect(types).toEqual(['FLOW_QUEST_CYCLE', 'FLOW_QUEST_TARGET_MISSING', 'FLOW_QUEST_TARGET_MISSING', 'FLOW_SWITCH_TARGET_MISSING']);
  });

  it('M32-T42 boundary: supply exactly equals count is legal; unknown switch target flagged only with scene list', () => {
    const scene = flatScene([
      spawn(),
      entity('gem1', { Transform: T(2, 0.5, 0), Item: { itemId: 'gem', displayName: 'Gem' } }),
      entity('q1', { Transform: T(0, 0, 5), Quest: { questId: 'one-gem', title: 'One gem', objectiveKind: 'collect', targetId: 'gem', count: 1, rewardItemId: '' } }),
      entity('gate', { Transform: T(8, 0, 0), Trigger: { action: 'sceneSwitch', message: '', questId: '', targetScene: 'nowhere', radius: 3, once: true } }),
    ]);
    const withList = diagnoseQa(scene, 1, { assetIndex: [], knownSceneIds: ['scene2'] });
    expect(withList.issues.filter((i) => i.type === 'FLOW_SWITCH_TARGET_MISSING')).toHaveLength(1);
    expect(withList.issues.filter((i) => i.type === 'FLOW_QUEST_TARGET_MISSING')).toHaveLength(0);
    const noList = diagnoseQa(scene, 1, { assetIndex: [] });
    expect(noList.issues.filter((i) => i.type === 'FLOW_SWITCH_TARGET_MISSING')).toHaveLength(0);
    expect(noList.skipped.some((s) => s.detectorClass === 'flow')).toBe(true);
  });
});

describe('M32 runtime detector', () => {
  it('M32-T50 negative: safe ground spawn -> zero runtime issues', () => {
    const r = diagnoseQa(flatScene([spawn(0, 0), box('crate', 5, 0.5, 5)]), 1, { assetIndex: [] });
    expect(r.issues.filter((i) => i.detectorClass === 'runtime')).toHaveLength(0);
  });

  it('M32-T51 positive: spawn inside obstacle + high fall + submerged detected', () => {
    const blocked = diagnoseQa(flatScene([spawn(0, 0), box('rock', 0, 0.5, 0, 2)]), 1, { assetIndex: [] });
    expect(blocked.issues.filter((i) => i.type === 'RUNTIME_SPAWN_BLOCKED')).toHaveLength(1);
    const high = diagnoseQa(flatScene([spawn(0, 0, 30)]), 1, { assetIndex: [] });
    const hi = high.issues.filter((i) => i.type === 'RUNTIME_SPAWN_UNSAFE');
    expect(hi).toHaveLength(1);
    expect(hi[0]!.measured['fallDistance']).toBeCloseTo(30, 1);
    const wetScene = flatScene([spawn(0, 0), entity('lake', { Transform: T(0, 0.5, 0), WaterBody: { radius: 10, waterLevel: 0.5 } })]);
    // sink terrain under the lake
    const grid = wetScene.terrain.grid!;
    for (let vx = 0; vx < grid.width; vx++) for (let vz = 0; vz < grid.depth; vz++) setVertex(grid, vx, vz, -2);
    const wet = diagnoseQa(wetScene, 1, { assetIndex: [] });
    expect(wet.issues.some((i) => i.type === 'RUNTIME_SPAWN_UNSAFE' && i.measured['inWater'] === 1)).toBe(true);
  });

  it('M32-T52 boundary: fall exactly at max is legal; multiple spawns warn', () => {
    const atMax = diagnoseQa(flatScene([spawn(0, 0, 10)]), 1, { assetIndex: [] });
    expect(atMax.issues.filter((i) => i.detectorClass === 'runtime')).toHaveLength(0);
    const multi = diagnoseQa(flatScene([spawn(0, 0), entity('spawn2', { Transform: T(5, 0, 5), PlayerStart: { yaw: 0 } })]), 1, { assetIndex: [] });
    expect(multi.issues.some((i) => i.measured['spawnCount'] === 2)).toBe(true);
  });

  it('M32-T53 incomplete: no PlayerStart -> runtime skipped explicitly', () => {
    const r = diagnoseQa(flatScene([box('a', 0, 0.5, 0)]), 1, { assetIndex: [] });
    expect(r.skipped.some((s) => s.detectorClass === 'runtime')).toBe(true);
  });
});

describe('M32 UI detector', () => {
  it('M32-T60 negative: short labels + unique ids -> zero UI issues', () => {
    const scene = flatScene([
      spawn(),
      entity('lever', { Transform: T(2, 0, 0), Interactable: { kind: 'use', itemId: '', prompt: 'Pull', range: 2.5, once: false } }),
      entity('q1', { Transform: T(0, 0, 5), Quest: { questId: 'q1', title: 'Start', objectiveKind: 'reach', targetId: 'lever', count: 1, rewardItemId: '' } }),
    ]);
    const r = diagnoseQa(scene, 1, { assetIndex: [] });
    expect(r.issues.filter((i) => i.detectorClass === 'ui')).toHaveLength(0);
  });

  it('M32-T61 positive: overflow text, empty prompt, duplicate questId, dangling ui binding', () => {
    const scene = flatScene([
      spawn(),
      entity('lever', { Transform: T(2, 0, 0), Interactable: { kind: 'use', itemId: '', prompt: 'x'.repeat(80), range: 2.5, once: false } }),
      entity('silent', { Transform: T(4, 0, 0), Interactable: { kind: 'use', itemId: '', prompt: '', range: 2.5, once: false } }),
      entity('q1', { Transform: T(0, 0, 5), Quest: { questId: 'dup', title: 'A', objectiveKind: 'reach', targetId: 'lever', count: 1, rewardItemId: '' } }),
      entity('q2', { Transform: T(0, 0, 8), Quest: { questId: 'dup', title: 'B', objectiveKind: 'reach', targetId: 'lever', count: 1, rewardItemId: '' } }),
    ]);
    scene.settings['ui'] = { questTrackerQuestId: 'ghost-quest' };
    const r = diagnoseQa(scene, 1, { assetIndex: [] });
    const types = r.issues.filter((i) => i.detectorClass === 'ui').map((i) => i.type).sort();
    expect(types).toEqual(['UI_BINDING_MISSING', 'UI_BINDING_MISSING', 'UI_DUPLICATE_ID', 'UI_TEXT_OVERFLOW']);
  });

  it('M32-T62 boundary: text exactly at budget is legal; same itemId same name is legal', () => {
    const atBudget = 'x'.repeat(60); // 60 * 7px = 420 = budget
    const scene = flatScene([
      spawn(),
      entity('lever', { Transform: T(2, 0, 0), Interactable: { kind: 'use', itemId: '', prompt: atBudget, range: 2.5, once: false } }),
      entity('g1', { Transform: T(0, 0.5, 5), Item: { itemId: 'gem', displayName: 'Gem' } }),
      entity('g2', { Transform: T(2, 0.5, 5), Item: { itemId: 'gem', displayName: 'Gem' } }),
    ]);
    const r = diagnoseQa(scene, 1, { assetIndex: [] });
    expect(r.issues.filter((i) => i.detectorClass === 'ui')).toHaveLength(0);
  });
});

describe('M32 authorized repair path (M13/M0 reuse)', () => {
  it('M32-T70: unauthorized detection changes nothing; authorized batch fix is one transaction; Undo restores', async () => {
    const scene = flatScene([spawn(), box('a', 0, 0.5, 5), box('b', 0.4, 0.5, 5)]);
    const { exec, submitTx } = await makeExecutor(scene);
    const hashBefore = sceneSnapshotHash(exec.getState());
    const revBefore = exec.revision;
    const qa = diagnoseQa(exec.getState(), exec.revision, { assetIndex: [] });
    // Detection alone: zero changes.
    expect(sceneSnapshotHash(exec.getState())).toBe(hashBefore);
    expect(exec.revision).toBe(revBefore);
    const issue = qa.issues.find((i) => i.type === 'COLLISION_INTERPENETRATION')!;
    const plan = planBatchFix(qaReportAsDiagnosticReport(qa), [issue.issueId], exec.getState(), exec.revision);
    expect(plan.ok).toBe(true);
    const tx = await submitTx(plan.commands);
    expect(tx.status).toBe('committed');
    expect(exec.revision).toBe(revBefore + 1); // single transaction
    const after = diagnoseQa(exec.getState(), exec.revision, { assetIndex: [] });
    expect(after.issues.filter((i) => i.detectorClass === 'collision')).toHaveLength(0);
    const undo = await exec.undo('owner');
    expect(undo.status).toBe('committed');
    const restored = diagnoseQa(exec.getState(), exec.revision, { assetIndex: [] });
    expect(restored.issues.filter((i) => i.detectorClass === 'collision')).toHaveLength(1);
  });

  it('M32-T71: stale diagnosis rejected; locked object rejected; batch with locked member rolls back whole', async () => {
    const scene = flatScene([
      spawn(), box('a', 0, 0.5, 5), box('b', 0.4, 0.5, 5),
      box('c', 10, 0.5, 5), box('d', 10.4, 0.5, 5, 1, { locked: true } as Partial<EntityData>),
    ]);
    const { exec, submitTx, submit } = await makeExecutor(scene);
    const qa = diagnoseQa(exec.getState(), exec.revision, { assetIndex: [] });
    const issues = qa.issues.filter((i) => i.type === 'COLLISION_INTERPENETRATION');
    expect(issues).toHaveLength(2);
    // Stale: move scene forward, then plan against old report.
    await submit('component.set', { entityId: 'a', componentType: 'Transform', fields: T(0, 0.5, 6) });
    const stalePlan = planBatchFix(qaReportAsDiagnosticReport(qa), issues.map((i) => i.issueId), exec.getState(), exec.revision);
    expect(stalePlan.ok).toBe(false);
    expect(stalePlan.rejected.every((r) => r.code === 'STALE_DIAGNOSIS')).toBe(true);
    // Fresh diagnosis: locked mover rejected at plan stage.
    const qa2 = diagnoseQa(exec.getState(), exec.revision, { assetIndex: [] });
    const issues2 = qa2.issues.filter((i) => i.type === 'COLLISION_INTERPENETRATION');
    const plan2 = planBatchFix(qaReportAsDiagnosticReport(qa2), issues2.map((i) => i.issueId), exec.getState(), exec.revision);
    expect(plan2.rejected.some((r) => r.code === 'LOCKED')).toBe(true);
    // Whole-batch rollback: force a transaction containing a locked edit.
    const revBefore = exec.revision;
    const hashBefore = sceneSnapshotHash(exec.getState());
    const bad = await submitTx([
      { type: 'component.set', params: { entityId: 'a', componentType: 'Transform', fields: T(0, 0.5, 9) } },
      { type: 'component.set', params: { entityId: 'd', componentType: 'Transform', fields: T(12, 0.5, 5) } },
    ]);
    expect(bad.status).not.toBe('committed');
    expect(exec.revision).toBe(revBefore);
    expect(sceneSnapshotHash(exec.getState())).toBe(hashBefore);
  });
});
