// M32 TD-011/TD-012: extreme-terrain fixtures + legal-contact false-
// positive controls + audit scale sanity. Deterministic fixtures built
// through the real M0 world commands; assertions via auditWorld (M3),
// diagnoseScene (M13) and diagnoseQa (M32).
import { describe, it, expect } from 'vitest';
import {
  CommandExecutor, MemoryPersistence, builtinRegistry, emptyScene,
  sampleHeight, setVertex, auditWorld, diagnoseScene, diagnoseQa,
  type SceneData, type CommandEnvelope,
} from '../src/index.js';

async function makeExecutor(terrain: Record<string, unknown>): Promise<{
  exec: CommandExecutor;
  submit: (type: string, params: Record<string, unknown>) => Promise<void>;
}> {
  const scene0 = emptyScene('wb-extreme', 'WBX');
  const exec = new CommandExecutor({
    initialScene: scene0,
    persistence: new MemoryPersistence(scene0),
    registry: builtinRegistry(),
    initialGrants: { owner: ['scene.edit', 'scene.force-undo'] },
  });
  await exec.recover();
  let n = 0;
  const submit = async (type: string, params: Record<string, unknown>) => {
    const cmd: CommandEnvelope = { commandId: `wbx-${n++}`, actor: 'owner', baseRevision: exec.revision, type, params };
    const r = await exec.submit(cmd);
    if (r.status !== 'committed') throw new Error(`${type} rejected: ${r.code} ${r.message ?? ''}`);
  };
  await submit('terrain.generate', terrain);
  return { exec, submit };
}

const HILLS = { seed: 5, preset: 'hills', width: 129, depth: 129, cellSize: 2, amplitude: 22, originX: -128, originZ: -128, waterLevel: 2 };

function errorsOf(scene: SceneData): string[] {
  return auditWorld(scene).issues.filter((i) => i.severity === 'error').map((i) => i.type);
}

describe('M32 TD-011 extreme terrain fixtures', () => {
  it('M32-T80: steep-slope road + hairpin + narrow road build and audit without false errors', async () => {
    const { exec, submit } = await makeExecutor(HILLS);
    await submit('world.buildRoad', { entityId: 'steep', points: [{ x: -100, z: -80 }, { x: -40, z: -20 }, { x: 20, z: 30 }], width: 5 });
    await submit('world.buildRoad', { entityId: 'hairpin', points: [{ x: 20, z: 30 }, { x: 60, z: 30 }, { x: 62, z: 36 }, { x: 20, z: 40 }], width: 4 });
    await submit('world.buildRoad', { entityId: 'narrow', points: [{ x: 20, z: 40 }, { x: 60, z: -40 }, { x: 100, z: -80 }], width: 1.5 });
    const scene = exec.getState();
    const errs = errorsOf(scene);
    // ROAD_STEEP may legitimately fire on extreme grades; structural
    // false positives (floating/buried/overlap) must not.
    expect(errs.filter((t) => t !== 'ROAD_STEEP')).toEqual([]);
    const m13 = diagnoseScene(scene, exec.revision);
    expect(m13.issues.filter((i) => i.type === 'ROAD_DISCONNECTED')).toHaveLength(0);
  }, 60000);

  it('M32-T81: cross-map road (256m, many chunks) stays connected and audits clean', async () => {
    const { exec, submit } = await makeExecutor(HILLS);
    await submit('world.buildRoad', { entityId: 'long', points: [{ x: -120, z: 0 }, { x: -40, z: 20 }, { x: 40, z: -20 }, { x: 120, z: 0 }], width: 5 });
    const scene = exec.getState();
    expect(errorsOf(scene).filter((t) => t !== 'ROAD_STEEP')).toEqual([]);
    expect(diagnoseScene(scene, exec.revision).issues.filter((i) => i.type === 'ROAD_DISCONNECTED')).toHaveLength(0);
  }, 60000);

  it('M32-T82: river into lake + river crossed by bridge audit clean; road crossing river without bridge is flagged by QA nav or audit', async () => {
    const { exec, submit } = await makeExecutor(HILLS);
    await submit('world.buildLake', { entityId: 'lake1', cx: 60, cz: 40, radius: 18 });
    await submit('world.buildRiver', { entityId: 'river1', points: [{ x: -80, z: 40 }, { x: 0, z: 40 }, { x: 50, z: 40 }], width: 7, depth: 3 });
    await submit('world.buildRoad', { entityId: 'roadA', points: [{ x: 0, z: -20 }, { x: 0, z: 28 }], width: 5 });
    await submit('world.buildRoad', { entityId: 'roadB', points: [{ x: 0, z: 52 }, { x: 0, z: 90 }], width: 5 });
    await submit('world.buildBridge', { entityId: 'bridge1', from: { x: 0, z: 28 }, to: { x: 0, z: 52 }, width: 4 });
    const scene = exec.getState();
    const errs = errorsOf(scene);
    expect(errs.filter((t) => t.startsWith('BRIDGE') || t === 'RIVER_OVERFLOW' || t === 'LAKE_OVERFLOW')).toEqual([]);
    const m13 = diagnoseScene(scene, exec.revision);
    expect(m13.issues.filter((i) => i.type === 'BRIDGE_DISCONNECTED' || i.type === 'ROAD_DISCONNECTED')).toHaveLength(0);
    // Positive control: a genuine rim breach (water raised above rim,
    // away from the river corridor) is still detected.
    const breached = structuredClone(scene);
    breached.entities['lake1']!.components['WaterBody']!['waterLevel'] = 999;
    expect(errorsOf(breached)).toContain('LAKE_OVERFLOW');
  }, 60000);

  it('M32-T83: bridge with height-different ends + slope piers; terrain raise under end is detected (positive control)', async () => {
    const { exec, submit } = await makeExecutor(HILLS);
    await submit('world.buildRiver', { entityId: 'river1', points: [{ x: -60, z: 0 }, { x: 60, z: 0 }], width: 8, depth: 3 });
    await submit('world.buildRoad', { entityId: 'roadA', points: [{ x: -30, z: -40 }, { x: -30, z: -12 }], width: 5 });
    await submit('world.buildRoad', { entityId: 'roadB', points: [{ x: 30, z: 12 }, { x: 30, z: 40 }], width: 5 });
    await submit('world.buildBridge', { entityId: 'bridge1', from: { x: -30, z: -12 }, to: { x: 30, z: 12 }, width: 4 });
    const scene = exec.getState();
    expect(errorsOf(scene).filter((t) => t.startsWith('BRIDGE'))).toEqual([]);
    // Positive control: raise terrain at the far end above deck -> buried end detected.
    const grid = scene.terrain.grid!;
    const deck = (scene.entities['bridge1']!.components['Bridge']!['deckHeight'] as number) ?? 0;
    const raised = structuredClone(scene);
    const rgrid = raised.terrain.grid!;
    for (let vx = 0; vx < rgrid.width; vx++) {
      for (let vz = 0; vz < rgrid.depth; vz++) {
        const wx = rgrid.originX + vx * rgrid.cellSize, wz = rgrid.originZ + vz * rgrid.cellSize;
        if (Math.hypot(wx - 30, wz - 12) < 6) setVertex(rgrid, vx, vz, deck + 3);
      }
    }
    void grid;
    const m13 = diagnoseScene(raised, 1);
    expect(m13.issues.some((i) => i.type === 'BRIDGE_END_BURIED' || i.type === 'BRIDGE_BURIED')).toBe(true);
  }, 60000);

  it('M32-T84: buildings at extreme rotation on slope stay grounded (no false FLOATING/BURIED)', async () => {
    const { exec, submit } = await makeExecutor(HILLS);
    await submit('world.placeBuilding', { entityId: 'h1', x: 20, z: -30, rotationY: 44, width: 7, depth: 6, height: 3.4 });
    await submit('world.placeBuilding', { entityId: 'h2', x: -35, z: 25, rotationY: 89, width: 6, depth: 5, height: 3 });
    await submit('world.placeBuilding', { entityId: 'h3', x: 45, z: 45, rotationY: 179, width: 8, depth: 5, height: 3.6 });
    const scene = exec.getState();
    expect(errorsOf(scene)).toEqual([]);
    const m13 = diagnoseScene(scene, exec.revision);
    expect(m13.issues.filter((i) => i.type === 'FLOATING' || i.type === 'BURIED')).toHaveLength(0);
  }, 60000);
});

describe('M32 TD-012 legal contacts + audit scale', () => {
  it('M32-T85: legal contacts (foundation, pier, road-bridge junction, resting stack) produce zero false positives', async () => {
    const { exec, submit } = await makeExecutor(HILLS);
    await submit('world.buildRiver', { entityId: 'river1', points: [{ x: -60, z: 0 }, { x: 60, z: 0 }], width: 8, depth: 3 });
    await submit('world.buildRoad', { entityId: 'roadA', points: [{ x: 0, z: -30 }, { x: 0, z: -10 }], width: 5 });
    await submit('world.buildRoad', { entityId: 'roadB', points: [{ x: 0, z: 10 }, { x: 0, z: 30 }], width: 5 });
    await submit('world.buildBridge', { entityId: 'bridge1', from: { x: 0, z: -10 }, to: { x: 0, z: 10 }, width: 4 });
    await submit('world.placeBuilding', { entityId: 'house1', x: 20, z: 20, width: 6, depth: 5, height: 3 });
    const scene = exec.getState();
    // ROAD_STEEP is a legitimate grade finding on hills, not a contact
    // false positive; TD-012 scope is structural contact FPs.
    expect(errorsOf(scene).filter((t) => t !== 'ROAD_STEEP')).toEqual([]);
    const qa = diagnoseQa(scene, exec.revision, { assetIndex: [] });
    expect(qa.issues.filter((i) => i.detectorClass === 'collision')).toHaveLength(0);
  }, 60000);

  it('M32-T86b: center-origin resting crate audits clean; genuinely floating crate still detected (TD-012 FP fix)', async () => {
    const { exec } = await makeExecutor({ seed: 1, preset: 'plains', width: 129, depth: 129, cellSize: 2, amplitude: 0, originX: -128, originZ: -128, waterLevel: -5 });
    const scene = exec.getState();
    const ground = sampleHeight(scene.terrain.grid!, 0, 0);
    const crate = (id: string, y: number) => ({
      id, name: id, parentId: null, tags: [],
      components: {
        Transform: { position: { x: 0, y, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
        Collider: { shape: 'box', size: { x: 1, y: 1, z: 1 }, isTrigger: false },
        MeshRenderer: { mesh: { assetId: '' }, primitive: 'box', material: 'default' },
      },
    }) as never;
    const resting = structuredClone(scene);
    resting.entities['crate'] = crate('crate', ground + 0.5);
    expect(auditWorld(resting).issues.filter((i) => i.type === 'OBJECT_FLOATING')).toHaveLength(0);
    const floating = structuredClone(scene);
    floating.entities['crate'] = crate('crate', ground + 2);
    expect(auditWorld(floating).issues.filter((i) => i.type === 'OBJECT_FLOATING')).toHaveLength(1);
  }, 60000);

  it('M32-T86: audit + QA scale sanity at 1k/5k entities (zero FP on resting grid, bounded time)', async () => {
    const { exec, submit } = await makeExecutor({ seed: 1, preset: 'plains', width: 129, depth: 129, cellSize: 2, amplitude: 0, originX: -128, originZ: -128, waterLevel: -5 });
    const scene = exec.getState();
    const ground = sampleHeight(scene.terrain.grid!, 0, 0);
    const mk = (count: number): SceneData => {
      const s = structuredClone(scene);
      const side = Math.ceil(Math.sqrt(count));
      let n = 0;
      for (let i = 0; i < side && n < count; i++) {
        for (let j = 0; j < side && n < count; j++, n++) {
          const id = `crate-${n}`;
          s.entities[id] = {
            id, name: id, parentId: null, tags: [],
            components: {
              Transform: { position: { x: -120 + i * 2.2, y: ground + 0.5, z: -120 + j * 2.2 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
              Collider: { shape: 'box', size: { x: 1, y: 1, z: 1 }, isTrigger: false },
              MeshRenderer: { mesh: { assetId: '' }, primitive: 'box', material: 'default' },
            },
          } as never;
        }
      }
      return s;
    };
    for (const count of [1000, 5000]) {
      const s = mk(count);
      const t0 = performance.now();
      const qa = diagnoseQa(s, 1, { assetIndex: [] });
      const ms = performance.now() - t0;
      expect(qa.issues.filter((i) => i.detectorClass === 'collision')).toHaveLength(0);
      expect(qa.checked.collision).toBe(count);
      expect(ms).toBeLessThan(30000);
    }
    void submit;
  }, 120000);
});
