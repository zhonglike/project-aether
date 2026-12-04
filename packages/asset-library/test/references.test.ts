// F4 asset reference report tests: every reference kind is found with
// precise locations; unreferenced assets report empty; stale hashes
// and dangling references are flagged.
import { describe, it, expect } from 'vitest';
import { emptyScene, emptyEntity } from '@aether/engine-core';
import { buildReferenceReport, deletionGuard, describeReference } from '../src/references.js';

const MESH = 'asset-mesh-0001';
const SOUND = 'asset-sound-0002';
const ORPHAN = 'asset-orphan-0003';
const HASH = 'c'.repeat(64);

function buildWorld() {
  const scene = emptyScene('scene-f4', 'F4 Scene');
  // Entity with registry assetRef field + stale hash on second entity.
  const hero = emptyEntity('e-hero', 'Hero');
  hero.components['MeshRenderer'] = { mesh: { assetId: MESH, contentHash: HASH }, primitive: '', material: 'default' };
  scene.entities[hero.id] = hero;
  const stale = emptyEntity('e-stale', 'StaleProp');
  stale.components['MeshRenderer'] = { mesh: { assetId: MESH, contentHash: 'd'.repeat(64) } };
  scene.entities[stale.id] = stale;
  // Dangling reference (asset not in library).
  const ghost = emptyEntity('e-ghost', 'Ghost');
  ghost.components['MeshRenderer'] = { mesh: { assetId: 'asset-ghost-9999' } };
  scene.entities[ghost.id] = ghost;
  // Prefab instance with an override assetRef.
  const inst = emptyEntity('e-inst', 'HouseInstance');
  inst.components['PrefabInstance'] = {
    prefabId: 'prefab-house', version: 1, members: {},
    overrides: { roof: { MeshRenderer: { mesh: { assetId: MESH, contentHash: HASH } } } },
  };
  scene.entities[inst.id] = inst;
  // Prefab template referencing the mesh.
  scene.settings['prefabs'] = {
    'prefab-house': {
      name: 'House', version: 1, rootLocalId: 'root',
      template: [{ localId: 'root', name: 'House', parentLocalId: null, tags: [], components: { MeshRenderer: { mesh: { assetId: MESH, contentHash: HASH } } } }],
    },
  };
  // Script graph: string param matching a known assetId + assetRef param.
  scene.settings['graphs'] = {
    'graph-main': {
      graphId: 'graph-main', name: 'Main', version: 1, permissions: [], variables: [], edges: [], groups: [],
      nodes: [
        { id: 'n1', type: 'audio.playSfx', params: { name: SOUND } },
        { id: 'n2', type: 'custom.thing', params: { target: { assetId: MESH, contentHash: HASH } } },
        { id: 'n3', type: 'audio.playSfx', params: { name: 'interact' } },
      ],
    },
  };
  // Generic scene setting assetRef.
  scene.settings['skybox'] = { texture: { assetId: SOUND, contentHash: HASH } };
  const entries = [
    { assetId: MESH, contentHash: HASH, dependencies: [SOUND] },
    { assetId: SOUND, contentHash: HASH, dependencies: [] },
    { assetId: ORPHAN, contentHash: HASH, dependencies: [] },
  ];
  return { scene, entries };
}

describe('F4 asset reference report', () => {
  it('F4-T01 finds every reference kind with precise locations', () => {
    const { scene, entries } = buildWorld();
    const report = buildReferenceReport([scene], entries);
    const meshRefs = report.byAsset[MESH]!;
    const kinds = new Set(meshRefs.map((r) => r.kind));
    expect(kinds).toEqual(new Set(['scene-entity', 'prefab-template', 'prefab-override', 'script-graph']));
    const heroRef = meshRefs.find((r) => r.entityId === 'e-hero')!;
    expect(heroRef.component).toBe('MeshRenderer');
    expect(heroRef.field).toBe('mesh');
    expect(heroRef.sceneId).toBe('scene-f4');
    const tplRef = meshRefs.find((r) => r.kind === 'prefab-template')!;
    expect(tplRef.prefabId).toBe('prefab-house');
    expect(tplRef.localId).toBe('root');
    const ovRef = meshRefs.find((r) => r.kind === 'prefab-override')!;
    expect(ovRef.entityId).toBe('e-inst');
    expect(ovRef.localId).toBe('roof');
    const graphRef = meshRefs.find((r) => r.kind === 'script-graph')!;
    expect(graphRef.graphId).toBe('graph-main');
    expect(graphRef.nodeId).toBe('n2');
    expect(graphRef.param).toBe('target');
  });

  it('F4-T02 sound asset: script string param + setting + library dependency', () => {
    const { scene, entries } = buildWorld();
    const report = buildReferenceReport([scene], entries);
    const soundRefs = report.byAsset[SOUND]!;
    expect(soundRefs.map((r) => r.kind).sort()).toEqual(['library-dependency', 'scene-setting', 'script-graph']);
    const dep = soundRefs.find((r) => r.kind === 'library-dependency')!;
    expect(dep.fromAssetId).toBe(MESH);
    const setting = soundRefs.find((r) => r.kind === 'scene-setting')!;
    expect(setting.path).toBe('skybox.texture');
    // 'interact' string param is not an assetId -> no phantom reference.
    expect(soundRefs.some((r) => r.nodeId === 'n3')).toBe(false);
  });

  it('F4-T03 unreferenced asset reports empty; deletion guard flags referenced', () => {
    const { scene, entries } = buildWorld();
    const report = buildReferenceReport([scene], entries);
    expect(report.byAsset[ORPHAN]).toBeUndefined();
    const guardOrphan = deletionGuard(report, ORPHAN);
    expect(guardOrphan.referenced).toBe(false);
    expect(guardOrphan.referenceCount).toBe(0);
    const guardMesh = deletionGuard(report, MESH);
    expect(guardMesh.referenced).toBe(true);
    expect(guardMesh.referenceCount).toBeGreaterThanOrEqual(5);
    expect(guardMesh.locations.length).toBe(guardMesh.referenceCount);
    expect(guardMesh.locations.some((l) => l.includes('Hero'))).toBe(true);
  });

  it('F4-T04 stale hash flagged; dangling reference separated', () => {
    const { scene, entries } = buildWorld();
    const report = buildReferenceReport([scene], entries);
    const staleRef = report.byAsset[MESH]!.find((r) => r.entityId === 'e-stale')!;
    expect(staleRef.staleHash).toBe(true);
    const heroRef = report.byAsset[MESH]!.find((r) => r.entityId === 'e-hero')!;
    expect(heroRef.staleHash).toBeUndefined();
    expect(report.dangling.length).toBe(1);
    expect(report.dangling[0]!.assetId).toBe('asset-ghost-9999');
    expect(report.dangling[0]!.missing).toBe(true);
    expect(report.totalReferences).toBe(Object.values(report.byAsset).reduce((a, v) => a + v.length, 0) + 1);
  });

  it('F4-T05 multi-scene scan merges with scene attribution; describe works', () => {
    const { scene, entries } = buildWorld();
    const scene2 = emptyScene('scene-f4-b', 'Second');
    const e = emptyEntity('e-b', 'BProp');
    e.components['MeshRenderer'] = { mesh: { assetId: ORPHAN, contentHash: HASH } };
    scene2.entities[e.id] = e;
    const report = buildReferenceReport([scene, scene2], entries);
    expect(report.scannedScenes).toEqual(['scene-f4', 'scene-f4-b']);
    const orphanRefs = report.byAsset[ORPHAN]!;
    expect(orphanRefs.length).toBe(1);
    expect(orphanRefs[0]!.sceneId).toBe('scene-f4-b');
    expect(describeReference(orphanRefs[0]!)).toContain('BProp');
  });
});
