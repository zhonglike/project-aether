// M15 crash-injection matrix with REAL worker_threads termination.
// Every crash is a genuine process exit (code 43) or transport terminate;
// the editor-side client and a formal GameRuntime in this process must
// survive untouched, and recovery must land on the last-good plan.

import { describe, expect, it } from 'vitest';
import { GameRuntime } from '@aether/runtime';
import type { EntityData, SceneData } from '@aether/engine-core';
import type { GraphDocument } from '@aether/scripting';
import { PreviewClient, PreviewCrashedError, type PreviewTransport } from '../src/client.js';
import { createNodePreviewTransport } from '../src/node-transport.js';
import type { PreviewFrame, PreviewHostMessage } from '../src/protocol.js';

function entity(id: string, name: string, pos: [number, number, number], components: EntityData['components']): EntityData {
  return {
    id, name, parentId: null, children: [], locked: false, visible: true, tags: [],
    components: {
      Transform: { position: { x: pos[0], y: pos[1], z: pos[2] }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
      ...components,
    },
  } as EntityData;
}

function doorGraph(doorY: number, rewardItem: string, version = 1): GraphDocument {
  return {
    format: 'aether-graph', formatVersion: 1, graphId: 'door-quest', name: 'Door & Quest', version,
    permissions: ['scene.transform', 'ui.message', 'game.inventory', 'game.flags'],
    variables: [],
    nodes: [
      { id: 'onLever', type: 'event.onInteract', x: 0, y: 0, params: { entityId: 'lever' } },
      { id: 'up', type: 'math.vec3', x: 0, y: 0, params: { x: 0, y: doorY, z: 0 } },
      { id: 'open', type: 'scene.setTransform', x: 0, y: 0, params: { entityId: 'door' } },
      { id: 'onQuest', type: 'event.onQuestComplete', x: 0, y: 0, params: { questId: 'q1' } },
      { id: 'reward', type: 'game.giveItem', x: 0, y: 0, params: { itemId: rewardItem } },
      { id: 'onPickup', type: 'event.onPickup', x: 0, y: 0, params: { itemId: 'crystal' } },
      { id: 'coin', type: 'game.giveItem', x: 0, y: 0, params: { itemId: 'coin' } },
    ],
    edges: [
      { id: 'e1', from: { node: 'onLever', port: 'out' }, to: { node: 'open', port: 'in' } },
      { id: 'e2', from: { node: 'up', port: 'value' }, to: { node: 'open', port: 'position' } },
      { id: 'e4', from: { node: 'onQuest', port: 'out' }, to: { node: 'reward', port: 'in' } },
      { id: 'e7', from: { node: 'onPickup', port: 'out' }, to: { node: 'coin', port: 'in' } },
    ],
    groups: [],
  };
}

function buildScene(graphs: Record<string, unknown>): SceneData {
  const entities: Record<string, EntityData> = {
    ground: entity('ground', 'Ground', [0, -0.5, 0], {
      Collider: { shape: 'box', size: { x: 60, y: 1, z: 60 }, isTrigger: false },
      MeshRenderer: { mesh: { assetId: '' }, primitive: 'box', material: 'default' },
    }),
    start: entity('start', 'Start', [0, 0, 8], { PlayerStart: { yaw: 0 } }),
    lever: entity('lever', 'Lever', [0, 0, 4], {
      Interactable: { kind: 'lever', prompt: 'Pull lever', range: 2.5, once: false },
      MeshRenderer: { mesh: { assetId: '' }, primitive: 'box', material: 'default' },
    }),
    door: entity('door', 'Door', [0, 1.5, 0], {
      Collider: { shape: 'box', size: { x: 2, y: 3, z: 0.5 }, isTrigger: false },
      MeshRenderer: { mesh: { assetId: '' }, primitive: 'box', material: 'default' },
    }),
    crystal: entity('crystal', 'Crystal', [0, 0, -4], {
      Interactable: { kind: 'pickup', itemId: 'crystal', prompt: 'Take crystal', range: 2.5, once: true },
      Item: { itemId: 'crystal' },
      MeshRenderer: { mesh: { assetId: '' }, primitive: 'box', material: 'default' },
    }),
    quest: entity('quest', 'Quest', [0, 0, 0], {
      Quest: { questId: 'q1', title: 'Fetch the crystal', objectiveKind: 'collect', targetId: 'crystal', count: 1, rewardItemId: 'gem' },
    }),
  };
  return {
    format: 'aether-scene', version: 1, sceneId: 'preview-scene', name: 'Preview Scene',
    entities, roots: Object.keys(entities), terrain: { heights: {} },
    settings: { graphs }, assets: {},
  } as SceneData;
}

function wrapAngle(a: number): number {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

async function walkTo(client: PreviewClient, x: number, z: number): Promise<PreviewFrame> {
  let f = client.currentFrame!;
  for (let i = 0; i < 60 * 15; i++) {
    const p = f.player!;
    const dx = x - p.position.x, dz = z - p.position.z;
    if (Math.hypot(dx, dz) <= 1.2) return f;
    const lookYaw = wrapAngle(p.yaw - Math.atan2(-dx, -dz));
    f = await client.stepAndWait({ held: ['moveForward'], pressed: [], lookYaw, lookPitch: 0 });
  }
  return f;
}

async function waitState(client: PreviewClient, state: string, timeoutMs = 15000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (client.status.state === state) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error(`preview state did not become ${state} (now ${client.status.state})`);
}

function doorY(f: PreviewFrame): number {
  return f.entities.find((e) => e.id === 'door')!.position.y;
}

describe('M15 crash matrix (real worker_threads)', () => {
  it('M15-T07: startup crash — worker exits during init; client reports crashed and recovers', async () => {
    // Raw transport: crash before init completes.
    const transport: PreviewTransport = createNodePreviewTransport();
    const exited = new Promise<{ code?: number; message?: string }>((resolve) => transport.onExit(resolve));
    transport.post({ kind: 'injectCrash', mode: 'startup' });
    const info = await exited;
    expect(info.code).toBe(43);
    transport.terminate();

    // Client level: crash right after start, then recover to running.
    const client = new PreviewClient(() => createNodePreviewTransport());
    const scene = buildScene({ 'door-quest': doorGraph(4.5, 'star', 1) });
    await client.start(scene);
    client.injectCrash('startup');
    await waitState(client, 'crashed');
    await client.recover();
    expect(client.status.state).toBe('running');
    expect(client.status.planVersion).toBe(1);
    expect(client.assertAssetHash(scene)).toBe(true);
    client.stop();
  }, 90000);

  it('M15-T08: execution crash — checkpoint restores door + inventory; formal runtime and asset hash untouched', async () => {
    const scene = buildScene({ 'door-quest': doorGraph(4.5, 'star', 1) });
    // Formal runtime in this process (stands in for the editor's own state).
    const formal = new GameRuntime();
    await formal.load(structuredClone(scene));
    formal.dispatchScriptEvent({ eventId: 'formal-1', type: 'pickup', payload: { itemId: 'crystal', entityId: 'crystal' }, durability: 'durable' });
    await formal.flushScripts();
    expect(formal.state.itemCount('coin')).toBe(1);

    const client = new PreviewClient(() => createNodePreviewTransport());
    await client.start(scene);
    await walkTo(client, 0, 4);
    let f = await client.stepAndWait({ held: [], pressed: ['interact'], lookYaw: 0, lookPitch: 0 });
    expect(doorY(f)).toBe(4.5);
    client.dispatchEvent({ eventId: 'pv-pick-1', type: 'pickup', payload: { itemId: 'crystal', entityId: 'crystal' } });
    f = await client.stepAndWait({ held: [], pressed: [], lookYaw: 0, lookPitch: 0 });
    expect(f.inventory['coin']).toBe(1);
    await client.requestCheckpoint();

    client.injectCrash('execution');
    await waitState(client, 'crashed');
    // Formal runtime unaffected by the preview crash.
    expect(formal.state.itemCount('coin')).toBe(1);
    expect(formal.phase).toBe('running');

    await client.recover();
    f = client.currentFrame!;
    expect(doorY(f)).toBe(4.5); // checkpoint state restored
    expect(f.inventory['coin']).toBe(1); // no duplicate reward after recovery
    expect(client.assertAssetHash(scene)).toBe(true);
    client.stop();
    formal.dispose();
  }, 120000);

  it('M15-T09: preCommit crash — swap never commits; recovery serves the old plan', async () => {
    const scene = buildScene({ 'door-quest': doorGraph(4.5, 'star', 1) });
    const client = new PreviewClient(() => createNodePreviewTransport());
    await client.start(scene);
    await expect(client.hotReload({ 'door-quest': doorGraph(9, 'moon', 2) }, { crashAt: 'preCommit' }))
      .rejects.toBeInstanceOf(PreviewCrashedError);
    await waitState(client, 'crashed');
    await client.recover();
    expect(client.status.planVersion).toBe(1);
    await walkTo(client, 0, 4);
    const f = await client.stepAndWait({ held: [], pressed: ['interact'], lookYaw: 0, lookPitch: 0 });
    expect(doorY(f)).toBe(4.5); // old plan behavior
    client.stop();
  }, 120000);

  it('M15-T10: postCommit crash — persisted commit record decides: recovery adopts generation 2, window events exactly once', async () => {
    // Semantics changed by review #10 (M15-T50): the swap commit record
    // is persisted BEFORE the atomic replace, so a crash after the
    // replace but before the ACK is a COMMITTED swap. The previous
    // ACK-inference semantics (unacked -> rollback) are superseded.
    const scene = buildScene({ 'door-quest': doorGraph(4.5, 'star', 1) });
    const client = new PreviewClient(() => createNodePreviewTransport());
    await client.start(scene);
    // Complete the quest under v1 (star reward), checkpoint it.
    client.dispatchEvent({ eventId: 'pv-q-1', type: 'questComplete', payload: { questId: 'q1' } });
    let f = await client.stepAndWait({ held: [], pressed: [], lookYaw: 0, lookPitch: 0 });
    expect(f.inventory['star']).toBe(1);
    await client.requestCheckpoint();
    // v2 swap: record persisted, replace executes, then crash before ACK.
    // Window events dispatched during the swap must survive exactly once.
    const reloadP = client.hotReload({ 'door-quest': doorGraph(9, 'moon', 2) }, { crashAt: 'postCommit' });
    client.dispatchEvent({ eventId: 'pv-q-2', type: 'questComplete', payload: { questId: 'q1' } });
    client.dispatchEvent({ eventId: 'pv-pick-1', type: 'pickup', payload: { itemId: 'crystal', entityId: 'crystal' } });
    await expect(reloadP).rejects.toBeInstanceOf(PreviewCrashedError);
    await waitState(client, 'crashed');
    // The record, not the missing ACK, decides: generation 2 is committed.
    expect(client.status.planVersion).toBe(2);
    expect(client.status.committedGeneration).toBe(2);
    await client.recover();
    expect(client.status.planVersion).toBe(2);
    expect(client.status.committedGeneration).toBeNull(); // consumed by replay
    f = client.currentFrame!;
    expect(f.inventory['star']).toBe(1); // checkpoint state preserved
    expect(f.inventory['moon']).toBe(1); // window quest event applied once under v2
    expect(f.inventory['coin']).toBe(1); // window pickup applied once
    // Manual replay: dedup keeps both exactly-once.
    client.dispatchEvent({ eventId: 'pv-q-2', type: 'questComplete', payload: { questId: 'q1' } });
    client.dispatchEvent({ eventId: 'pv-pick-1', type: 'pickup', payload: { itemId: 'crystal', entityId: 'crystal' } });
    f = await client.stepAndWait({ held: [], pressed: [], lookYaw: 0, lookPitch: 0 });
    expect(f.inventory['moon']).toBe(1);
    expect(f.inventory['coin']).toBe(1);
    // New plan behavior; old instances fenced (door opens to 9, not 4.5).
    await walkTo(client, 0, 4);
    f = await client.stepAndWait({ held: [], pressed: ['interact'], lookYaw: 0, lookPitch: 0 });
    expect(doorY(f)).toBe(9);
    expect(client.assertAssetHash(scene)).toBe(true);
    client.stop();
  }, 120000);

  it('M15-T50: swap-ACK crash window — generation consistent, old set fenced, double recovery never re-commits', async () => {
    const scene = buildScene({ 'door-quest': doorGraph(4.5, 'star', 1) });
    // Formal runtime in this process must stay untouched throughout.
    const formal = new GameRuntime();
    await formal.load(structuredClone(scene));
    formal.dispatchScriptEvent({ eventId: 'formal-t50', type: 'pickup', payload: { itemId: 'crystal', entityId: 'crystal' }, durability: 'durable' });
    await formal.flushScripts();
    expect(formal.state.itemCount('coin')).toBe(1);

    const client = new PreviewClient(() => createNodePreviewTransport());
    await client.start(scene);
    const reloadP = client.hotReload({ 'door-quest': doorGraph(9, 'moon', 2) }, { crashAt: 'postCommit' });
    client.dispatchEvent({ eventId: 't50-q', type: 'questComplete', payload: { questId: 'q1' } });
    await expect(reloadP).rejects.toBeInstanceOf(PreviewCrashedError);
    await waitState(client, 'crashed');
    const committed = client.status.committedGeneration;
    expect(committed).toBe(2);
    expect(formal.state.itemCount('coin')).toBe(1);
    expect(formal.phase).toBe('running');

    await client.recover();
    // Generation after recovery == generation in the commit record.
    expect(client.status.planVersion).toBe(committed);
    let f = client.currentFrame!;
    expect(f.planVersion).toBe(committed);
    expect(f.inventory['moon']).toBe(1); // window event exactly once
    expect(f.inventory['star'] ?? 0).toBe(0); // old plan never granted it
    expect(client.assertAssetHash(scene)).toBe(true);

    // Second crash + recovery: same generation, no re-commit, no dupes.
    client.injectCrash('execution');
    await waitState(client, 'crashed');
    await client.recover();
    expect(client.status.planVersion).toBe(2);
    expect(client.status.committedGeneration).toBeNull();
    f = client.currentFrame!;
    expect(f.inventory['moon']).toBe(1);
    // Fence: old plan behavior is gone for good (door to 9 under v2).
    await walkTo(client, 0, 4);
    f = await client.stepAndWait({ held: [], pressed: ['interact'], lookYaw: 0, lookPitch: 0 });
    expect(doorY(f)).toBe(9);
    expect(client.assertAssetHash(scene)).toBe(true);
    expect(formal.state.itemCount('coin')).toBe(1);
    client.stop();
    formal.dispose();
  }, 180000);

  it('M15-T50b: postRecord crash — record persisted, replace never ran; recovery still adopts the recorded generation', async () => {
    const scene = buildScene({ 'door-quest': doorGraph(4.5, 'star', 1) });
    const client = new PreviewClient(() => createNodePreviewTransport());
    await client.start(scene);
    const reloadP = client.hotReload({ 'door-quest': doorGraph(9, 'moon', 2) }, { crashAt: 'postRecord' });
    client.dispatchEvent({ eventId: 't50b-pick', type: 'pickup', payload: { itemId: 'crystal', entityId: 'crystal' } });
    await expect(reloadP).rejects.toBeInstanceOf(PreviewCrashedError);
    await waitState(client, 'crashed');
    expect(client.status.committedGeneration).toBe(2);
    await client.recover();
    expect(client.status.planVersion).toBe(2);
    const f0 = client.currentFrame!;
    expect(f0.inventory['coin']).toBe(1); // window event applied once under v2
    await walkTo(client, 0, 4);
    const f = await client.stepAndWait({ held: [], pressed: ['interact'], lookYaw: 0, lookPitch: 0 });
    expect(doorY(f)).toBe(9);
    expect(client.assertAssetHash(scene)).toBe(true);
    client.stop();
  }, 120000);

  it('M15-T11: continuous crashes x3 — each recovery lands on last-good, hash stable', async () => {
    const scene = buildScene({ 'door-quest': doorGraph(4.5, 'star', 1) });
    const client = new PreviewClient(() => createNodePreviewTransport());
    await client.start(scene);
    for (let round = 0; round < 3; round++) {
      client.injectCrash('execution');
      await waitState(client, 'crashed');
      await client.recover();
      expect(client.status.state).toBe('running');
      expect(client.status.planVersion).toBe(1);
      expect(client.assertAssetHash(scene)).toBe(true);
      const f = await client.stepAndWait({ held: [], pressed: [], lookYaw: 0, lookPitch: 0 });
      expect(f.planVersion).toBe(1);
    }
    expect(client.counters.crashes).toBe(3);
    expect(client.counters.workersCreated).toBe(4);
    client.stop();
  }, 180000);
});
