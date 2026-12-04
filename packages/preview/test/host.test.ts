// M15 host/swap tests (in-process host core + GameRuntime swap semantics).
// Real Worker crash semantics live in worker.test.ts.

import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { FIXED_DT, GameRuntime, type InputFrame } from '@aether/runtime';
import type { EntityData, SceneData } from '@aether/engine-core';
import type { GraphDocument } from '@aether/scripting';
import { PreviewHostCore } from '../src/host-core.js';
import { PreviewClient, type PreviewTransport } from '../src/client.js';
import { sceneAssetHash, type PreviewHostMessage } from '../src/protocol.js';

function frame(held: string[] = [], pressed: string[] = [], lookYaw = 0): InputFrame {
  return { held: new Set(held as never[]), pressed: new Set(pressed as never[]), lookYaw, lookPitch: 0 };
}

function wrapAngle(a: number): number {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}

function walkTo(rt: GameRuntime, x: number, z: number, maxFrames = 60 * 20, tol = 1.2): boolean {
  const player = rt.player!;
  let stuck = 0;
  let last = { ...player.position };
  for (let i = 0; i < maxFrames; i++) {
    const p = player.position;
    const dx = x - p.x, dz = z - p.z;
    if (Math.hypot(dx, dz) <= tol) return true;
    const lookYaw = wrapAngle(player.yaw - Math.atan2(-dx, -dz));
    rt.step(FIXED_DT, frame(stuck > 30 ? ['moveForward', 'moveRight'] : ['moveForward'], [], lookYaw));
    if (Math.hypot(p.x - last.x, p.z - last.z) < 0.02) stuck++; else stuck = 0;
    last = { ...player.position };
  }
  const p = player.position;
  return Math.hypot(x - p.x, z - p.z) <= tol + 1;
}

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

function varGraph(vars: { id: string; name: string; type: string; initial: unknown }[], version = 1, withSet = true): GraphDocument {
  return {
    format: 'aether-graph', formatVersion: 1, graphId: 'vars', name: 'Vars', version,
    permissions: ['game.flags'],
    variables: vars as GraphDocument['variables'],
    nodes: withSet ? [
      { id: 'ev', type: 'event.onStart', x: 0, y: 0, params: {} },
      { id: 'five', type: 'math.constNumber', x: 0, y: 0, params: { value: 5 } },
      { id: 'set', type: 'var.set', x: 0, y: 0, params: { variableId: 'count' } },
    ] : [
      { id: 'ev', type: 'event.onStart', x: 0, y: 0, params: {} },
    ],
    edges: withSet ? [
      { id: 'e1', from: { node: 'ev', port: 'out' }, to: { node: 'set', port: 'in' } },
      { id: 'e2', from: { node: 'five', port: 'value' }, to: { node: 'set', port: 'value' } },
    ] : [],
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

function doorY(rt: GameRuntime): number {
  const t = rt.renderScene!.entities['door']!.components['Transform']!['position'] as { y: number };
  return t.y;
}

describe('M15 script hot reload (runtime level)', () => {
  it('M15-T01: atomic swap — old serves until linearization point, new serves after; plan version increments once', async () => {
    const rt = new GameRuntime();
    await rt.load(buildScene({ 'door-quest': doorGraph(4.5, 'star', 1) }));
    expect(rt.currentScriptPlanVersion).toBe(1);
    rt.dispatchScriptEvent({ eventId: 'lever-1', type: 'interact', payload: { entityId: 'lever' } });
    await rt.flushScripts();
    expect(doorY(rt)).toBe(4.5);

    const prepared = rt.prepareScriptSwap({ 'door-quest': doorGraph(9, 'moon', 2) });
    expect(prepared.ok).toBe(true);
    // Prepared but not committed: old plan still serving.
    rt.dispatchScriptEvent({ eventId: 'lever-2', type: 'interact', payload: { entityId: 'lever' } });
    await rt.flushScripts();
    expect(doorY(rt)).toBe(4.5);
    expect(rt.currentScriptPlanVersion).toBe(1);

    const report = await rt.commitScriptSwap(prepared);
    expect(report.ok).toBe(true);
    expect(report.linearizationPoint).toBe('instances-map-swap');
    expect(report.planVersion).toBe(2);
    expect(report.disposedGraphIds).toEqual(['door-quest']);
    rt.dispatchScriptEvent({ eventId: 'lever-3', type: 'interact', payload: { entityId: 'lever' } });
    await rt.flushScripts();
    expect(doorY(rt)).toBe(9);
    // Lifecycle: 2 created, 1 disposed, 1 active.
    expect(rt.scriptLifecycleCounts).toEqual({ created: 2, disposed: 1, active: 1 });
    rt.dispose();
  });

  it('M15-T02: prepare failure (compile error) leaves old instances untouched and serving', async () => {
    const rt = new GameRuntime();
    await rt.load(buildScene({ 'door-quest': doorGraph(4.5, 'star', 1) }));
    const bad = { ...doorGraph(9, 'moon', 2), nodes: [{ id: 'x', type: 'nope.nope', x: 0, y: 0, params: {} }], edges: [] };
    const report = await rt.swapScripts({ 'door-quest': bad });
    expect(report.ok).toBe(false);
    expect(report.diagnostics[0]!.diagnostics.some((d) => d.code === 'UNSUPPORTED_NODE')).toBe(true);
    expect(rt.currentScriptPlanVersion).toBe(1);
    rt.dispatchScriptEvent({ eventId: 'lever-1', type: 'interact', payload: { entityId: 'lever' } });
    await rt.flushScripts();
    expect(doorY(rt)).toBe(4.5);
    rt.dispose();
  });

  it('M15-T03: migration — same-type vars migrate, added/dropped reported, type change rejects whole swap', async () => {
    const rt = new GameRuntime();
    await rt.load(buildScene({
      vars: varGraph([{ id: 'count', name: 'Count', type: 'number', initial: 0 }, { id: 'legacy', name: 'Legacy', type: 'string', initial: 'x' }], 1),
    }));
    await rt.flushScripts(); // onStart sets count=5

    const typeChange = await rt.swapScripts({
      vars: varGraph([{ id: 'count', name: 'Count', type: 'string', initial: '0' }], 2, false),
    });
    expect(typeChange.ok).toBe(false);
    expect(typeChange.rejected[0]!.code).toBe('MIGRATION_TYPE_MISMATCH');
    expect(rt.currentScriptPlanVersion).toBe(1);

    const ok = await rt.swapScripts({
      vars: varGraph([{ id: 'count', name: 'Count', type: 'number', initial: 0 }, { id: 'extra', name: 'Extra', type: 'bool', initial: true }], 2),
    });
    expect(ok.ok).toBe(true);
    const mig = ok.migrations.find((m) => m.graphId === 'vars')!;
    expect(mig.migratedVars).toEqual(['count']);
    expect(mig.droppedVars).toEqual(['legacy']);
    expect(mig.addedVars).toEqual(['extra']);
    // Migrated value survives: save shows count=5 (not reset to initial 0).
    const { MemorySaveStorage } = await import('@aether/runtime');
    const save = rt.save(new MemorySaveStorage(), 'slot1');
    expect(save.scriptState!.instances['vars']!.vars['count']).toBe(5);
    expect(save.scriptState!.instances['vars']!.vars['extra']).toBe(true);
    expect(save.scriptState!.instances['vars']!.vars['legacy']).toBeUndefined();
    rt.dispose();
  });

  it('M15-T04: events dispatched during the swap window queue to the NEW instance exactly once', async () => {
    const rt = new GameRuntime();
    await rt.load(buildScene({ 'door-quest': doorGraph(4.5, 'star', 1) }));
    const prepared = rt.prepareScriptSwap({ 'door-quest': doorGraph(9, 'moon', 2) });
    const commitP = rt.commitScriptSwap(prepared); // swapping=true synchronously until quiesce await
    rt.dispatchScriptEvent({ eventId: 'during-1', type: 'interact', payload: { entityId: 'lever' } });
    expect(rt.pendingScriptEventCount).toBe(1);
    const report = await commitP;
    expect(report.ok).toBe(true);
    expect(report.pendingEventsFlushed).toBe(1);
    // New plan handled it (door 9), exactly once.
    expect(doorY(rt)).toBe(9);
    const reports = rt.scriptReports.filter((r) => r.eventId === 'during-1');
    expect(reports).toHaveLength(1);
    expect(reports[0]!.status).toBe('completed');
    rt.dispose();
  });

  it('M15-T05: fenced/disposed old instance can never execute again; durable dedupe survives swap', async () => {
    const rt = new GameRuntime();
    await rt.load(buildScene({ 'door-quest': doorGraph(4.5, 'star', 1) }));
    // Durable quest reward under v1.
    rt.dispatchScriptEvent({ eventId: 'q-1', type: 'questComplete', payload: { questId: 'q1' }, durability: 'durable' });
    await rt.flushScripts();
    expect(rt.state.itemCount('star')).toBe(1);
    const before = rt.scriptLifecycleCounts;
    const report = await rt.swapScripts({ 'door-quest': doorGraph(9, 'moon', 2) });
    expect(report.ok).toBe(true);
    const after = rt.scriptLifecycleCounts;
    expect(after.created).toBe(before.created + 1);
    expect(after.disposed).toBe(before.disposed + 1);
    // Replay the same durable event: migrated dedupe -> no moon, no second star.
    rt.dispatchScriptEvent({ eventId: 'q-1', type: 'questComplete', payload: { questId: 'q1' }, durability: 'durable' });
    await rt.flushScripts();
    expect(rt.state.itemCount('star')).toBe(1);
    expect(rt.state.itemCount('moon')).toBe(0);
    // New quest event under v2 grants moon.
    rt.dispatchScriptEvent({ eventId: 'q-2', type: 'questComplete', payload: { questId: 'q1' }, durability: 'durable' });
    await rt.flushScripts();
    expect(rt.state.itemCount('moon')).toBe(1);
    rt.dispose();
  });

  it('M15-T06: 50 hot reloads — lifecycle counts stable, each event effect exactly once', async () => {
    const rt = new GameRuntime();
    await rt.load(buildScene({ 'door-quest': doorGraph(4.5, 'star', 1) }));
    for (let i = 0; i < 50; i++) {
      const report = await rt.swapScripts({ 'door-quest': doorGraph(i % 2 === 0 ? 9 : 4.5, i % 2 === 0 ? 'moon' : 'star', 2 + i) });
      expect(report.ok).toBe(true);
      rt.dispatchScriptEvent({ eventId: `pick-${i}`, type: 'pickup', payload: { itemId: 'crystal', entityId: 'crystal' }, durability: 'durable' });
      await rt.flushScripts();
    }
    expect(rt.state.itemCount('coin')).toBe(50); // exactly once per event
    expect(rt.scriptLifecycleCounts).toEqual({ created: 51, disposed: 50, active: 1 });
    expect(rt.pendingScriptEventCount).toBe(0);
    expect(rt.currentScriptPlanVersion).toBe(51);
    rt.dispose();
  }, 60000);

  it('M15-T50c: quiesce/execute split — window events snapshot at quiesce flush to the NEW set exactly once', async () => {
    const rt = new GameRuntime();
    await rt.load(buildScene({ 'door-quest': doorGraph(4.5, 'star', 1) }));
    const prepared = rt.prepareScriptSwap({ 'door-quest': doorGraph(9, 'moon', 2) });
    expect(prepared.ok).toBe(true);
    const quiesced = await rt.quiesceScriptSwap(prepared);
    expect(quiesced).not.toBeNull();
    // Window event arrives while quiesced: queued, not executed by old set.
    rt.dispatchScriptEvent({ eventId: 'win-1', type: 'questComplete', payload: { questId: 'q1' } });
    expect(rt.state.itemCount('star')).toBe(0);
    expect(rt.state.itemCount('moon')).toBe(0);
    const report = await rt.executeScriptSwap(prepared);
    expect(report.ok).toBe(true);
    expect(report.pendingEventsFlushed).toBe(1);
    expect(rt.state.itemCount('moon')).toBe(1); // new plan handled it
    expect(rt.state.itemCount('star')).toBe(0); // old plan never saw it
    // Replay: dedup keeps it exactly-once.
    rt.dispatchScriptEvent({ eventId: 'win-1', type: 'questComplete', payload: { questId: 'q1' } });
    await rt.flushScripts();
    expect(rt.state.itemCount('moon')).toBe(1);
    rt.dispose();
  }, 60000);

  it('M15-T50d: abort after quiesce — window events flush to the OLD set, prepared instances disposed', async () => {
    const rt = new GameRuntime();
    await rt.load(buildScene({ 'door-quest': doorGraph(4.5, 'star', 1) }));
    const prepared = rt.prepareScriptSwap({ 'door-quest': doorGraph(9, 'moon', 2) });
    expect(prepared.ok).toBe(true);
    const quiesced = await rt.quiesceScriptSwap(prepared);
    expect(quiesced).not.toBeNull();
    rt.dispatchScriptEvent({ eventId: 'win-2', type: 'questComplete', payload: { questId: 'q1' } });
    await rt.abortScriptSwap(prepared);
    expect(rt.currentScriptPlanVersion).toBe(1); // old generation untouched
    expect(rt.state.itemCount('star')).toBe(1); // old plan handled the window event
    expect(rt.state.itemCount('moon')).toBe(0);
    expect(rt.scriptLifecycleCounts.active).toBe(1);
    expect(rt.scriptLifecycleCounts.disposed).toBe(1); // prepared instance disposed
    rt.dispose();
  }, 60000);

  it('M15-T12: scene patch — moved lever + material change apply, player pose and script override preserved; terrain forces full reload', async () => {
    const scene = buildScene({ 'door-quest': doorGraph(4.5, 'star', 1) });
    const rt = new GameRuntime();
    await rt.load(scene);
    expect(walkTo(rt, 0, 4)).toBe(true);
    rt.step(FIXED_DT, frame([], ['interact']));
    await rt.flushScripts();
    expect(doorY(rt)).toBe(4.5);
    const pose = { ...rt.player!.position };

    const patched = structuredClone(scene);
    patched.entities['lever']!.components['Transform']!['position'] = { x: 5, y: 0, z: 4 };
    patched.entities['door']!.components['MeshRenderer']!['material'] = 'brass';
    const result = rt.patchScene(patched, ['lever', 'door'], []);
    expect(result.fullReload).toBe(false);
    expect(result.applied).toEqual(['lever', 'door']);
    // Player pose preserved; script door override reapplied on new base.
    expect(Math.hypot(rt.player!.position.x - pose.x, rt.player!.position.z - pose.z)).toBeLessThan(0.01);
    expect(doorY(rt)).toBe(4.5);
    expect(rt.renderScene!.entities['door']!.components['MeshRenderer']!['material']).toBe('brass');
    // Moved lever is interactable at its new position.
    expect(walkTo(rt, 5, 4)).toBe(true);
    rt.step(FIXED_DT, frame([], ['interact']));
    await rt.flushScripts();
    expect(rt.events.some((e) => e.type === 'interact' && e.entityId === 'lever')).toBe(true);
    // Removal.
    const removed = rt.patchScene(patched, [], ['crystal']);
    expect(removed.removed).toEqual(['crystal']);
    expect(rt.renderScene!.entities['crystal']).toBeUndefined();
    // Terrain change -> fullReload signal.
    const terrainChanged = structuredClone(patched);
    terrainChanged.terrain = { heights: { '0,0': 1 } } as SceneData['terrain'];
    expect(rt.patchScene(terrainChanged, [], []).fullReload).toBe(true);
    rt.dispose();
  }, 60000);
});

describe('M15 preview host + client (loopback)', () => {
  function loopback(): { client: PreviewClient; host: PreviewHostCore; sent: PreviewHostMessage[] } {
    const sent: PreviewHostMessage[] = [];
    let msgCb: ((m: PreviewHostMessage) => void) | null = null;
    const host = new PreviewHostCore({
      send: (m) => { sent.push(m); msgCb?.(m); },
      onCrashRequest: () => { throw new Error('loopback crash (worker tests cover real exits)'); },
    });
    const transport: PreviewTransport = {
      post: (m) => { void host.handle(m); },
      onMessage: (cb) => { msgCb = cb; return () => { msgCb = null; }; },
      onExit: () => () => undefined,
      terminate: () => undefined,
    };
    return { client: new PreviewClient(() => transport), host, sent };
  }

  it('M15-T13: preview runs isolated — asset hash unchanged, scene object untouched, checkpoint is preview-local', async () => {
    const scene = buildScene({ 'door-quest': doorGraph(4.5, 'star', 1) });
    const originalJson = JSON.stringify(scene);
    const { client } = loopback();
    await client.start(scene);
    expect(client.status.state).toBe('running');
    expect(client.status.planVersion).toBe(1);
    // Drive the preview: walk to lever via input frames.
    let f = client.currentFrame!;
    for (let i = 0; i < 60 * 15 && Math.hypot(f.player!.position.x - 0, f.player!.position.z - 4) > 1.2; i++) {
      const p = f.player!;
      const lookYaw = wrapAngle(p.yaw - Math.atan2(-(0 - p.position.x), -(4 - p.position.z)));
      f = await client.stepAndWait({ held: ['moveForward'], pressed: [], lookYaw, lookPitch: 0 });
    }
    f = await client.stepAndWait({ held: [], pressed: ['interact'], lookYaw: 0, lookPitch: 0 });
    expect(f.entities.find((e) => e.id === 'door')!.position.y).toBe(4.5);
    // Asset hash + input scene untouched by the whole preview session.
    expect(client.assertAssetHash(scene)).toBe(true);
    expect(sceneAssetHash(scene)).toBe(client.expectedAssetHash);
    expect(JSON.stringify(scene)).toBe(originalJson);
    // Checkpoint exists and is a preview save (sceneId matches).
    const cp = await client.requestCheckpoint();
    expect(JSON.parse(cp.saveJson).sceneId).toBe('preview-scene');
    client.stop();
  }, 60000);

  it('M15-T14: pause freezes ticks, stepOnce advances exactly one tick, restart resets state', async () => {
    const { client } = loopback();
    await client.start(buildScene({ 'door-quest': doorGraph(4.5, 'star', 1) }));
    client.pause();
    const sync = await client.stepAndWait({ held: [], pressed: [], lookYaw: 0, lookPitch: 0 });
    const t0 = sync.tick;
    const f1 = await client.stepAndWait({ held: ['moveForward'], pressed: [], lookYaw: 0, lookPitch: 0 });
    expect(f1.tick).toBe(t0); // paused: no tick advance
    const f2 = await client.stepOnceAndWait({ held: [], pressed: [], lookYaw: 0, lookPitch: 0 });
    expect(f2.tick).toBe(t0 + 1);
    client.resume();
    // Grant a coin, then restart fresh: inventory resets.
    client.dispatchEvent({ eventId: 'p-1', type: 'pickup', payload: { itemId: 'crystal', entityId: 'crystal' } });
    await client.stepAndWait({ held: [], pressed: [], lookYaw: 0, lookPitch: 0 });
    expect(client.currentFrame!.inventory['coin']).toBe(1);
    await client.restartFresh();
    expect(client.currentFrame!.inventory['coin'] ?? 0).toBe(0);
    client.stop();
  }, 60000);

  it('M15-T06b: 50 host hot reloads via client — counters stable, no duplicate effects', async () => {
    const { client, host } = loopback();
    await client.start(buildScene({ 'door-quest': doorGraph(4.5, 'star', 1) }));
    for (let i = 0; i < 50; i++) {
      const report = await client.hotReload({ 'door-quest': doorGraph(i % 2 === 0 ? 9 : 4.5, 'star', 2 + i) });
      expect(report.ok).toBe(true);
      client.dispatchEvent({ eventId: `hp-${i}`, type: 'pickup', payload: { itemId: 'crystal', entityId: 'crystal' } });
      await client.stepAndWait({ held: [], pressed: [], lookYaw: 0, lookPitch: 0 });
    }
    expect(client.currentFrame!.inventory['coin']).toBe(50);
    expect(host.scriptLifecycle).toEqual({ created: 51, disposed: 50, active: 1 });
    expect(host.counters.hotReloads).toBe(50);
    expect(client.status.planVersion).toBe(51);
    client.stop();
  }, 120000);

  it('M15-T50a: host emits swapCommitRecord before the result; client persists it and generation advances at record time', async () => {
    const { client, sent } = loopback();
    await client.start(buildScene({ 'door-quest': doorGraph(4.5, 'star', 1) }));
    const report = await client.hotReload({ 'door-quest': doorGraph(9, 'moon', 2) });
    expect(report.ok).toBe(true);
    const kinds = sent.map((m) => m.kind);
    const recordIdx = kinds.indexOf('swapCommitRecord');
    const resultIdx = kinds.indexOf('hotReloadResult');
    expect(recordIdx).toBeGreaterThan(-1);
    expect(recordIdx).toBeLessThan(resultIdx); // record precedes ACK
    const record = sent[recordIdx] as Extract<PreviewHostMessage, { kind: 'swapCommitRecord' }>;
    expect(record.generation).toBe(2);
    expect(record.planHashes['door-quest']).toBe(report.planHashes['door-quest']);
    expect(client.status.planVersion).toBe(2);
    expect(client.status.committedGeneration).toBeNull(); // consumed by result ACK
    client.stop();
  }, 60000);

  it('M15-T50b: commit record rejected — swap aborts, old plan keeps running, window events reach the old set', async () => {
    const sent: PreviewHostMessage[] = [];
    const host = new PreviewHostCore({
      send: (m) => {
        sent.push(m);
        if (m.kind === 'swapCommitRecord') {
          // Client refuses to persist (e.g. graphs hash mismatch).
          void host.handle({ kind: 'commitRecordAck', swapId: m.swapId, accepted: false });
        }
      },
      onCrashRequest: () => { throw new Error('no crash in this test'); },
    });
    await host.handle({ kind: 'init', protocol: 1, scene: buildScene({ 'door-quest': doorGraph(4.5, 'star', 1) }) });
    await host.handle({ kind: 'hotReload', requestId: 1, graphs: { 'door-quest': doorGraph(9, 'moon', 2) } });
    const result = sent.find((m) => m.kind === 'hotReloadResult') as Extract<PreviewHostMessage, { kind: 'hotReloadResult' }>;
    expect(result.report.ok).toBe(false);
    expect(result.report.rejected[0]?.code).toBe('COMMIT_RECORD_REJECTED');
    expect(host.planVersion).toBe(1);
    // Old plan still serves events.
    await host.handle({ kind: 'dispatchEvent', event: { eventId: 'rej-1', type: 'questComplete', payload: { questId: 'q1' } } });
    const frameMsg = sent.filter((m) => m.kind === 'frame').pop() as Extract<PreviewHostMessage, { kind: 'frame' }>;
    expect(frameMsg.frame.inventory['star']).toBe(1);
    expect(frameMsg.frame.inventory['moon'] ?? 0).toBe(0);
  }, 60000);

  it('M15-T15: architecture — client never executes scripts; host runs only behind worker entries', () => {
    const clientSrc = readFileSync(new URL('../src/client.ts', import.meta.url), 'utf8');
    // Type-only imports from runtime are fine; value execution paths are not.
    expect(clientSrc).not.toMatch(/new GameRuntime/);
    expect(clientSrc).not.toMatch(/new ScriptExecutor/);
    expect(clientSrc).not.toMatch(/import \{[^}]*GameRuntime/);
    const hostSrc = readFileSync(new URL('../src/host-core.ts', import.meta.url), 'utf8');
    expect(hostSrc).toMatch(/new GameRuntime/);
    // The only instantiations of the host are worker entries.
    const nodeEntry = readFileSync(new URL('../src/node-worker-entry.ts', import.meta.url), 'utf8');
    expect(nodeEntry).toMatch(/new PreviewHostCore/);
    expect(nodeEntry).toMatch(/process\.exit/);
  });

  it('M15-T15b: architecture — editor main thread never instantiates the game runtime; only the worker entry hosts it', () => {
    const panel = readFileSync(new URL('../../../apps/editor/src/PreviewPanel.tsx', import.meta.url), 'utf8');
    expect(panel).not.toMatch(/new GameRuntime/);
    expect(panel).not.toMatch(/new ScriptExecutor/);
    expect(panel).not.toMatch(/from '@aether\/runtime'/);
    const workerEntry = readFileSync(new URL('../../../apps/editor/src/preview-worker.ts', import.meta.url), 'utf8');
    expect(workerEntry).toMatch(/new PreviewHostCore/);
    const transport = readFileSync(new URL('../../../apps/editor/src/previewTransport.ts', import.meta.url), 'utf8');
    expect(transport).toMatch(/new Worker\(/);
  });

  it('M26-T16: incremental frames — steady-state deltas omit unchanged entities; client merge stays complete', async () => {
    const { client, sent } = loopback();
    await client.start(buildScene({ 'door-quest': doorGraph(4.5, 'star', 1) }));
    const ready = sent.find((m) => m.kind === 'ready') as Extract<PreviewHostMessage, { kind: 'ready' }>;
    expect(ready.frame.full).toBe(true);
    const fullCount = ready.frame.entities.length;
    expect(fullCount).toBeGreaterThan(3);
    // Idle steps: nothing moves except the player settling; delta frames
    // must carry strictly fewer entities than the full frame.
    let sawDelta = false;
    for (let i = 0; i < 30; i++) {
      const f = await client.stepAndWait({ held: [], pressed: [], lookYaw: 0, lookPitch: 0 });
      // Consumer-visible frame is always complete (client-merged).
      expect(f.entities.length).toBe(fullCount);
      expect(f.full).toBe(true);
    }
    const wireFrames = sent.filter((m) => m.kind === 'frame') as Extract<PreviewHostMessage, { kind: 'frame' }>[];
    for (const wf of wireFrames) {
      if (!wf.frame.full) {
        sawDelta = true;
        expect(wf.frame.entities.length).toBeLessThan(fullCount);
      }
    }
    expect(sawDelta).toBe(true);
    expect(client.lastWireFrameBytes).toBeLessThan(JSON.stringify(ready.frame).length);
    // Removal via scene patch: merged frame drops the entity.
    const patched = buildScene({ 'door-quest': doorGraph(4.5, 'star', 1) });
    delete patched.entities['crystal'];
    client.patchScene(patched);
    const after = await client.stepAndWait({ held: [], pressed: [], lookYaw: 0, lookPitch: 0 });
    expect(after.entities.find((e) => e.id === 'crystal')).toBeUndefined();
    expect(after.entities.length).toBe(fullCount - 1);
    client.stop();
  }, 60000);
});
