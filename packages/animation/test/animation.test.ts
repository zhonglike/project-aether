import { describe, expect, it } from 'vitest';
import { writeGlb, type MeshData } from '@aether/modeling';
import { validateStateMachine, type AnimStateMachineDef } from '@aether/engine-core';
import {
  AnimatorRuntime, inspectGltfAnimation, parseGltf,
  computeBoneMatrices, inverseBindMatrices, skinVertex, quatFromAxisAngle,
  type JointDefLike,
} from '../src/index.js';

const HIERARCHY: JointDefLike[] = [
  { name: 'root', parent: -1, translation: [0, 0, 0], rotation: [0, 0, 0, 1] },
  { name: 'arm', parent: 0, translation: [0, 1, 0], rotation: [0, 0, 0, 1] },
];

function testMesh(): MeshData {
  // Quad: bottom verts on root, top verts on arm.
  const positions = new Float32Array([-0.5, 0, 0, 0.5, 0, 0, 0.5, 2, 0, -0.5, 2, 0]);
  const joints = new Uint16Array([0, 0, 0, 0, 0, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]);
  const weights = new Float32Array([1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0, 1, 0, 0, 0]);
  return {
    name: 'test-rig',
    positions,
    normals: new Float32Array([0, 0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1]),
    uvs: new Float32Array([0, 0, 1, 0, 1, 1, 0, 1]),
    indices: new Uint32Array([0, 1, 2, 0, 2, 3]),
    groups: [{ name: 'body', materialIndex: 0, triangleStart: 0, triangleCount: 2 }],
    materials: [{ name: 'm', baseColor: [0.8, 0.2, 0.2, 1], metallic: 0, roughness: 0.8 }],
    textures: [],
    skin: { hierarchy: HIERARCHY.map((j) => ({ ...j })), joints, weights },
    animations: [
      {
        name: 'walk', duration: 1,
        channels: [
          { joint: 0, path: 'translation', times: [0, 1], values: [0, 0, 0, 0, 0, 1] },
          { joint: 1, path: 'rotation', times: [0, 0.5, 1], values: [0, 0, 0, 1, ...quatFromAxisAngle([1, 0, 0], 0.5), 0, 0, 0, 1] },
        ],
      },
      { name: 'idle', duration: 2, channels: [{ joint: 1, path: 'rotation', times: [0, 2], values: [0, 0, 0, 1, 0, 0, 0, 1] }] },
    ],
  };
}

describe('glTF skin/clip inspection', () => {
  it('extracts clips, root track and skin info from a valid skinned GLB', () => {
    const info = inspectGltfAnimation(writeGlb(testMesh()));
    expect(info.errors).toEqual([]);
    expect(info.skins).toHaveLength(1);
    expect(info.skins[0]!.joints).toBe(2);
    expect(info.skins[0]!.hasInverseBindMatrices).toBe(true);
    expect(info.skinnedPrimitives).toBe(1);
    const walk = info.clips.find((c) => c.name === 'walk')!;
    expect(walk.duration).toBe(1);
    expect(walk.rootTrack?.positions).toEqual([0, 0, 0, 0, 0, 1]);
    expect(info.clips.find((c) => c.name === 'idle')!.duration).toBe(2);
  });

  it('rejects truncated GLB with a named error', () => {
    const glb = writeGlb(testMesh());
    const info = inspectGltfAnimation(glb.subarray(0, 30));
    expect(info.errors.length).toBeGreaterThan(0);
  });

  it('rejects a skin whose IBM count mismatches the joint count', () => {
    const glb = writeGlb(testMesh());
    const { json } = parseGltf(glb);
    const ibmAcc = (json.skins as { inverseBindMatrices: number }[])[0]!.inverseBindMatrices;
    (json.accessors as { count: number }[])[ibmAcc]!.count = 1;
    // Re-embed modified JSON into a GLB shell.
    const jsonBytes = new TextEncoder().encode(JSON.stringify(json));
    const pad = (4 - (jsonBytes.length % 4)) % 4;
    const binOff = 20 + new DataView(glb.buffer, glb.byteOffset).getUint32(12, true);
    const binChunk = glb.subarray(binOff);
    const out = new Uint8Array(20 + jsonBytes.length + pad + binChunk.length);
    const dv = new DataView(out.buffer);
    out.set([0x67, 0x6c, 0x54, 0x46]);
    dv.setUint32(4, 2, true);
    dv.setUint32(8, out.length, true);
    dv.setUint32(12, jsonBytes.length + pad, true);
    out.set([0x4a, 0x53, 0x4f, 0x4e], 16);
    out.set(jsonBytes, 20);
    for (let i = 0; i < pad; i++) out[20 + jsonBytes.length + i] = 0x20;
    out.set(binChunk, 20 + jsonBytes.length + pad);
    const info = inspectGltfAnimation(out);
    expect(info.errors.some((e) => e.includes('inverseBindMatrices count'))).toBe(true);
  });

  it('rejects joint indices outside the skin', () => {
    const mesh = testMesh();
    mesh.skin!.joints[8] = 7; // vertex 2 → joint 7 (only 2 joints exist)
    const info = inspectGltfAnimation(writeGlb(mesh));
    expect(info.errors.some((e) => e.includes('joint indices outside'))).toBe(true);
  });
});

describe('CPU skinning math', () => {
  it('bind pose reproduces the original vertex', () => {
    const ibm = inverseBindMatrices(HIERARCHY);
    const bones = computeBoneMatrices(HIERARCHY, ibm);
    const p = skinVertex([0.5, 2, 0], [1, 0, 0, 0], [1, 0, 0, 0], bones);
    expect(p[0]).toBeCloseTo(0.5, 5);
    expect(p[1]).toBeCloseTo(2, 5);
    expect(p[2]).toBeCloseTo(0, 5);
  });

  it('rotating the arm joint 90° about X swings the tip forward', () => {
    const ibm = inverseBindMatrices(HIERARCHY);
    const pose = new Map([[1, { translation: [0, 1, 0] as [number, number, number], rotation: quatFromAxisAngle([1, 0, 0], Math.PI / 2) }]]);
    const bones = computeBoneMatrices(HIERARCHY, ibm, pose);
    // Tip at (0,2,0) is 1m above the arm joint (0,1,0); +90° about X maps +Y→+Z... 
    // rotation about +X by +90°: Y→Z, so tip → (0, 1, 1).
    const p = skinVertex([0, 2, 0], [1, 0, 0, 0], [1, 0, 0, 0], bones);
    expect(p[0]).toBeCloseTo(0, 5);
    expect(p[1]).toBeCloseTo(1, 5);
    expect(p[2]).toBeCloseTo(1, 5);
  });

  it('blended weights interpolate between joints', () => {
    const ibm = inverseBindMatrices(HIERARCHY);
    const pose = new Map([[0, { translation: [1, 0, 0] as [number, number, number], rotation: [0, 0, 0, 1] as [number, number, number, number] }]]);
    const bones = computeBoneMatrices(HIERARCHY, ibm, pose);
    // Root moved +1 X; arm inherits it. 50/50 blend of root/arm at (0,0,0) → (1,0,0).
    const p = skinVertex([0, 0, 0], [0, 1, 0, 0], [0.5, 0.5, 0, 0], bones);
    expect(p[0]).toBeCloseTo(1, 5);
  });
});

const SM: AnimStateMachineDef = {
  initialState: 'idle',
  parameters: [
    { name: 'speed', type: 'float', default: 0 },
    { name: 'jump', type: 'trigger', default: false },
    { name: 'grounded', type: 'bool', default: true },
  ],
  states: [
    { name: 'idle', clip: 'idle', loop: true, blendIn: 0.1 },
    { name: 'walk', clip: 'walk', loop: true, blendIn: 0.2 },
    { name: 'air', clip: 'idle', loop: false, blendIn: 0.05 },
  ],
  transitions: [
    { from: 'idle', to: 'walk', conditions: [{ param: 'speed', op: '>', value: 0.1 }] },
    { from: 'walk', to: 'idle', conditions: [{ param: 'speed', op: '<=', value: 0.1 }] },
    { from: '*', to: 'air', conditions: [{ param: 'jump', op: '==', value: true }] },
    { from: 'air', to: 'idle', conditions: [{ param: 'grounded', op: '==', value: true }], exitTime: 0.5 },
  ],
};

const CLIPS = [
  { name: 'idle', duration: 2 },
  { name: 'walk', duration: 1, rootTrack: { times: [0, 1], positions: [0, 0, 0, 0, 0, 1] } },
];

describe('state-machine validation', () => {
  it('accepts the sample machine', () => {
    expect(validateStateMachine(SM, CLIPS)).toEqual([]);
  });
  it('rejects unknown clip references', () => {
    const bad = structuredClone(SM);
    bad.states[0]!.clip = 'nope';
    expect(validateStateMachine(bad, CLIPS).some((e) => e.includes("clip 'nope'"))).toBe(true);
  });
  it('rejects duplicate states, bad transitions and type-mismatched conditions', () => {
    const bad = structuredClone(SM);
    bad.states.push({ name: 'idle', clip: 'idle' });
    bad.transitions.push({ from: 'ghost', to: 'idle' });
    bad.transitions.push({ from: 'idle', to: 'walk', conditions: [{ param: 'grounded', op: '>', value: true }] });
    const errors = validateStateMachine(bad, CLIPS);
    expect(errors.some((e) => e.includes('duplicate state'))).toBe(true);
    expect(errors.some((e) => e.includes("from 'ghost'"))).toBe(true);
    expect(errors.some((e) => e.includes("op '>' is invalid"))).toBe(true);
  });
  it('AnimatorRuntime refuses an invalid definition', () => {
    expect(() => new AnimatorRuntime({ ...SM, initialState: 'ghost' }, CLIPS)).toThrow(/invalid state machine/);
  });
});

describe('AnimatorRuntime', () => {
  it('transitions on parameters and crossfades weights', () => {
    const rt = new AnimatorRuntime(SM, CLIPS);
    let r = rt.update(0.1);
    expect(r.state).toBe('idle');
    rt.setParam('speed', 2);
    r = rt.update(0.05);
    expect(r.transitioned).toEqual({ from: 'idle', to: 'walk' });
    expect(r.state).toBe('walk');
    // Mid-fade: both clips present, weights sum to 1.
    r = rt.update(0.05);
    const sum = r.blends.reduce((s, b) => s + b.weight, 0);
    expect(sum).toBeCloseTo(1, 5);
    expect(r.blends.map((b) => b.clip).sort()).toEqual(['idle', 'walk']);
    // Fade completes (0.2s): only walk remains.
    r = rt.update(0.3);
    expect(r.blends).toHaveLength(1);
    expect(r.blends[0]!.clip).toBe('walk');
    expect(r.blends[0]!.weight).toBeCloseTo(1, 5);
  });

  it('trigger fires once and is consumed', () => {
    const rt = new AnimatorRuntime(SM, CLIPS);
    rt.setTrigger('jump');
    const r = rt.update(0.05);
    expect(r.state).toBe('air');
    expect(rt.getParam('jump')).toBe(false);
  });

  it('exitTime gates the return transition; non-loop clip clamps finished', () => {
    const rt = new AnimatorRuntime(SM, CLIPS);
    rt.setTrigger('jump');
    rt.update(0.05); // → air (clip idle 2s, non-loop)
    rt.setParam('grounded', true);
    let r = rt.update(0.5); // normalized 0.25 < 0.5 → stays
    expect(r.state).toBe('air');
    r = rt.update(0.6); // normalized > 0.5 → idle
    expect(r.state).toBe('idle');
    // Force air again and run past clip end without grounded.
    rt.setParam('grounded', false);
    rt.setTrigger('jump');
    rt.update(0.05);
    r = rt.update(3);
    expect(r.state).toBe('air');
    expect(r.blends[0]!.finished).toBe(true);
    expect(r.blends[0]!.time).toBeCloseTo(2, 5);
  });

  it('pause freezes time; speed scales advance', () => {
    const rt = new AnimatorRuntime(SM, CLIPS);
    rt.playing = false;
    const r1 = rt.update(1);
    expect(r1.stateTime).toBe(0);
    rt.playing = true;
    rt.speed = 2;
    const r2 = rt.update(0.25);
    expect(r2.stateTime).toBeCloseTo(0.5, 5);
  });

  it('root motion integrates across loop wraps', () => {
    const rt = new AnimatorRuntime(SM, CLIPS);
    rt.rootMotion = true;
    rt.setParam('speed', 2); // keep walk from transitioning back to idle
    rt.play('walk', 0);
    rt.update(0.5);
    let d = rt.consumeRootDelta();
    expect(d.z).toBeCloseTo(0.5, 5);
    rt.update(0.75); // crosses the 1s loop boundary
    d = rt.consumeRootDelta();
    expect(d.z).toBeCloseTo(0.75, 5);
    rt.update(2.25);
    d = rt.consumeRootDelta();
    expect(d.z).toBeCloseTo(2.25, 5);
  });

  it('snapshot/restore reproduces state, params and time', () => {
    const rt = new AnimatorRuntime(SM, CLIPS);
    rt.setParam('speed', 3);
    rt.update(0.4);
    const snap = rt.snapshot();
    const rt2 = new AnimatorRuntime(SM, CLIPS);
    rt2.restore(snap);
    expect(rt2.state).toBe('walk');
    expect(rt2.getParam('speed')).toBe(3);
    expect(rt2.time).toBeCloseTo(snap.stateTime, 5);
    const a = rt.update(0.1);
    const b = rt2.update(0.1);
    expect(b.blends[0]!.time).toBeCloseTo(a.blends[0]!.time, 5);
  });

  it('rejects invalid params and dt', () => {
    const rt = new AnimatorRuntime(SM, CLIPS);
    expect(() => rt.setParam('nope', 1)).toThrow(/unknown animation parameter/);
    expect(() => rt.setParam('speed', true)).toThrow(/float/);
    expect(() => rt.update(-1)).toThrow(/dt/);
    expect(() => rt.play('ghost')).toThrow(/unknown animation state/);
  });
});
