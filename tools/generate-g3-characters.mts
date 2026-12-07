// G3 sample character generator (2.3.0): builds two original skinned
// characters procedurally — a humanoid hero (idle/walk/run/jump/fall)
// and a quadruped robot (idle/walk, different hierarchy) — and writes
// deterministic GLBs plus a manifest. No external assets; re-running
// this script reproduces byte-identical output.
//
//   ./node_modules/.bin/tsx tools/generate-g3-characters.mts
import * as fs from 'node:fs';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { writeGlb, type AnimationClip, type JointDef, type MeshData } from '../packages/modeling/src/index.js';
import { inspectGltfAnimation, quatFromAxisAngle, quatMul } from '../packages/animation/src/index.js';

type Q = [number, number, number, number];
const IDENTITY: Q = [0, 0, 0, 1];

interface BoxSpec {
  center: [number, number, number];
  size: [number, number, number];
  joint: number;
  material: number;
  /** Optional second joint blend (smooth joints): weight on joint2. */
  joint2?: number;
  weight2?: number;
}

function buildMesh(name: string, hierarchy: JointDef[], boxes: BoxSpec[], materials: MeshData['materials'], animations: AnimationClip[]): MeshData {
  const positions: number[] = [];
  const normals: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  const joints: number[] = [];
  const weights: number[] = [];
  const groups: MeshData['groups'] = [];
  // Sort boxes by material so each material forms one group.
  const sorted = [...boxes].sort((a, b) => a.material - b.material);
  let triCursor = 0;
  let curMat = -1;
  let groupStart = 0;
  const flush = () => {
    if (curMat >= 0 && triCursor > groupStart) {
      groups.push({ name: `mat-${curMat}`, materialIndex: curMat, triangleStart: groupStart, triangleCount: triCursor - groupStart });
    }
  };
  const FACES: { n: [number, number, number]; corners: [number, number, number][] }[] = [
    { n: [0, 0, 1], corners: [[-1, -1, 1], [1, -1, 1], [1, 1, 1], [-1, 1, 1]] },
    { n: [0, 0, -1], corners: [[1, -1, -1], [-1, -1, -1], [-1, 1, -1], [1, 1, -1]] },
    { n: [1, 0, 0], corners: [[1, -1, 1], [1, -1, -1], [1, 1, -1], [1, 1, 1]] },
    { n: [-1, 0, 0], corners: [[-1, -1, -1], [-1, -1, 1], [-1, 1, 1], [-1, 1, -1]] },
    { n: [0, 1, 0], corners: [[-1, 1, 1], [1, 1, 1], [1, 1, -1], [-1, 1, -1]] },
    { n: [0, -1, 0], corners: [[-1, -1, -1], [1, -1, -1], [1, -1, 1], [-1, -1, 1]] },
  ];
  for (const box of sorted) {
    if (box.material !== curMat) { flush(); curMat = box.material; groupStart = triCursor; }
    const [cx, cy, cz] = box.center;
    const [sx, sy, sz] = box.size;
    for (const face of FACES) {
      const base = positions.length / 3;
      for (const [dx, dy, dz] of face.corners) {
        positions.push(cx + (dx * sx) / 2, cy + (dy * sy) / 2, cz + (dz * sz) / 2);
        normals.push(...face.n);
        uvs.push(dx > 0 ? 1 : 0, dy > 0 ? 1 : 0);
        const w2 = box.weight2 ?? 0;
        joints.push(box.joint, box.joint2 ?? box.joint, 0, 0);
        weights.push(1 - w2, w2, 0, 0);
      }
      indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
      triCursor += 2;
    }
  }
  flush();
  return {
    name,
    positions: new Float32Array(positions),
    normals: new Float32Array(normals),
    uvs: new Float32Array(uvs),
    indices: new Uint32Array(indices),
    groups,
    materials,
    textures: [],
    skin: { hierarchy, joints: new Uint16Array(joints), weights: new Float32Array(weights) },
    animations,
  };
}

// ---- clip helpers ---------------------------------------------------------

function rotChannel(joint: number, period: number, keys: [number, Q][]): AnimationClip['channels'][number] {
  return {
    joint, path: 'rotation',
    times: keys.map(([t]) => t * period),
    values: keys.flatMap(([, q]) => q),
  };
}

function swingKeys(amplitude: number, phase = 0, axis: [number, number, number] = [1, 0, 0], base: Q = IDENTITY): [number, Q][] {
  const keys: [number, Q][] = [];
  for (let i = 0; i <= 4; i++) {
    const f = i / 4;
    const angle = Math.sin((f + phase) * Math.PI * 2) * amplitude;
    keys.push([f, quatMul(base, quatFromAxisAngle(axis, angle))]);
  }
  return keys;
}

function rootTrack(period: number, stride: number, bobAmp = 0, baseY = 0): AnimationClip['channels'][number] {
  const times = [0, period / 4, period / 2, (3 * period) / 4, period];
  const values: number[] = [];
  for (let i = 0; i < 5; i++) {
    const f = i / 4;
    values.push(0, baseY + Math.abs(Math.sin(f * Math.PI * 2)) * bobAmp, stride * f);
  }
  return { joint: 0, path: 'translation', times, values };
}

// ---- hero (humanoid, 14 joints) -------------------------------------------
// 0 root(hips) 1 spine 2 chest 3 head
// 4 shoulderL 5 elbowL 6 handL | 7 shoulderR 8 elbowR 9 handR
// 10 hipL 11 kneeL 12 footL | 13 hipR 14 kneeR 15 footR  (16 joints)

function heroHierarchy(): JointDef[] {
  const j = (name: string, parent: number, t: [number, number, number]): JointDef => ({ name, parent, translation: t, rotation: IDENTITY });
  return [
    j('root', -1, [0, 0.95, 0]),
    j('spine', 0, [0, 0.22, 0]),
    j('chest', 1, [0, 0.22, 0]),
    j('head', 2, [0, 0.28, 0]),
    j('shoulderL', 2, [0.24, 0.16, 0]),
    j('elbowL', 4, [0.06, -0.3, 0]),
    j('handL', 5, [0.02, -0.28, 0]),
    j('shoulderR', 2, [-0.24, 0.16, 0]),
    j('elbowR', 7, [-0.06, -0.3, 0]),
    j('handR', 8, [-0.02, -0.28, 0]),
    j('hipL', 0, [0.11, -0.06, 0]),
    j('kneeL', 10, [0, -0.44, 0]),
    j('footL', 11, [0, -0.44, 0]),
    j('hipR', 0, [-0.11, -0.06, 0]),
    j('kneeR', 13, [0, -0.44, 0]),
    j('footR', 14, [0, -0.44, 0]),
  ];
}

function heroBoxes(): BoxSpec[] {
  const SUIT = 0, SKIN = 1, DARK = 2, ACCENT = 3;
  return [
    // pelvis + torso
    { center: [0, 0.92, 0], size: [0.34, 0.2, 0.22], joint: 0, material: DARK },
    { center: [0, 1.12, 0], size: [0.36, 0.24, 0.24], joint: 1, material: SUIT },
    { center: [0, 1.36, 0], size: [0.4, 0.26, 0.26], joint: 2, material: SUIT },
    { center: [0, 1.36, 0.14], size: [0.18, 0.12, 0.02], joint: 2, material: ACCENT },
    // head + cap
    { center: [0, 1.62, 0], size: [0.24, 0.26, 0.24], joint: 3, material: SKIN },
    { center: [0, 1.78, 0], size: [0.28, 0.06, 0.28], joint: 3, material: ACCENT },
    { center: [0, 1.74, 0.16], size: [0.2, 0.03, 0.1], joint: 3, material: ACCENT },
    // arms (upper along shoulder→elbow, forearm elbow→hand)
    { center: [0.29, 1.42, 0], size: [0.11, 0.3, 0.11], joint: 4, material: SUIT },
    { center: [0.33, 1.12, 0], size: [0.1, 0.28, 0.1], joint: 5, material: SUIT },
    { center: [0.35, 0.95, 0], size: [0.09, 0.1, 0.09], joint: 6, material: SKIN },
    { center: [-0.29, 1.42, 0], size: [0.11, 0.3, 0.11], joint: 7, material: SUIT },
    { center: [-0.33, 1.12, 0], size: [0.1, 0.28, 0.1], joint: 8, material: SUIT },
    { center: [-0.35, 0.95, 0], size: [0.09, 0.1, 0.09], joint: 9, material: SKIN },
    // legs (thigh hip→knee, shin knee→foot, shoe)
    { center: [0.11, 0.67, 0], size: [0.15, 0.44, 0.16], joint: 10, material: DARK },
    { center: [0.11, 0.23, 0], size: [0.13, 0.44, 0.14], joint: 11, material: DARK },
    { center: [0.11, 0.04, 0.05], size: [0.13, 0.08, 0.26], joint: 12, material: ACCENT },
    { center: [-0.11, 0.67, 0], size: [0.15, 0.44, 0.16], joint: 13, material: DARK },
    { center: [-0.11, 0.23, 0], size: [0.13, 0.44, 0.14], joint: 14, material: DARK },
    { center: [-0.11, 0.04, 0.05], size: [0.13, 0.08, 0.26], joint: 15, material: ACCENT },
  ];
}

function heroClips(): AnimationClip[] {
  const idle: AnimationClip = {
    name: 'idle', duration: 2,
    channels: [
      rotChannel(2, 2, swingKeys(0.03, 0, [1, 0, 0])),
      rotChannel(3, 2, swingKeys(0.06, 0.25, [0, 1, 0])),
      rotChannel(4, 2, swingKeys(0.04, 0)),
      rotChannel(7, 2, swingKeys(0.04, 0.5)),
      { joint: 0, path: 'translation', times: [0, 1, 2], values: [0, 0.95, 0, 0, 0.96, 0, 0, 0.95, 0] },
    ],
  };
  const walkPeriod = 0.8;
  const walk: AnimationClip = {
    name: 'walk', duration: walkPeriod,
    channels: [
      rootTrack(walkPeriod, 1.76, 0.02, 0.95),
      rotChannel(10, walkPeriod, swingKeys(0.55, 0)),
      rotChannel(13, walkPeriod, swingKeys(0.55, 0.5)),
      rotChannel(11, walkPeriod, swingKeys(0.35, 0.15)),
      rotChannel(14, walkPeriod, swingKeys(0.35, 0.65)),
      rotChannel(4, walkPeriod, swingKeys(0.4, 0.5)),
      rotChannel(7, walkPeriod, swingKeys(0.4, 0)),
      rotChannel(5, walkPeriod, swingKeys(0.2, 0.5)),
      rotChannel(8, walkPeriod, swingKeys(0.2, 0)),
      rotChannel(1, walkPeriod, swingKeys(0.05, 0, [0, 1, 0])),
    ],
  };
  const runPeriod = 0.55;
  const run: AnimationClip = {
    name: 'run', duration: runPeriod,
    channels: [
      rootTrack(runPeriod, 2.42, 0.05, 0.95),
      rotChannel(10, runPeriod, swingKeys(0.9, 0)),
      rotChannel(13, runPeriod, swingKeys(0.9, 0.5)),
      rotChannel(11, runPeriod, swingKeys(0.7, 0.15)),
      rotChannel(14, runPeriod, swingKeys(0.7, 0.65)),
      rotChannel(4, runPeriod, swingKeys(0.7, 0.5)),
      rotChannel(7, runPeriod, swingKeys(0.7, 0)),
      rotChannel(5, runPeriod, swingKeys(0.5, 0.5)),
      rotChannel(8, runPeriod, swingKeys(0.5, 0)),
      rotChannel(2, runPeriod, [[0, quatFromAxisAngle([1, 0, 0], 0.18)], [1, quatFromAxisAngle([1, 0, 0], 0.18)]]),
    ],
  };
  const jump: AnimationClip = {
    name: 'jump', duration: 0.6,
    channels: [
      { joint: 0, path: 'translation', times: [0, 0.12, 0.3, 0.48, 0.6], values: [0, 0.95, 0, 0, 0.8, 0.1, 0, 1.0, 0.5, 0, 0.82, 0.75, 0, 0.95, 0.85] },
      rotChannel(10, 0.6, [[0, IDENTITY], [0.2, quatFromAxisAngle([1, 0, 0], -0.5)], [0.5, quatFromAxisAngle([1, 0, 0], 0.3)], [0.8, quatFromAxisAngle([1, 0, 0], -0.45)], [1, IDENTITY]]),
      rotChannel(13, 0.6, [[0, IDENTITY], [0.2, quatFromAxisAngle([1, 0, 0], -0.5)], [0.5, quatFromAxisAngle([1, 0, 0], -0.2)], [0.8, quatFromAxisAngle([1, 0, 0], -0.45)], [1, IDENTITY]]),
      rotChannel(11, 0.6, [[0, IDENTITY], [0.2, quatFromAxisAngle([1, 0, 0], 0.7)], [0.5, quatFromAxisAngle([1, 0, 0], 0.15)], [0.8, quatFromAxisAngle([1, 0, 0], 0.6)], [1, IDENTITY]]),
      rotChannel(14, 0.6, [[0, IDENTITY], [0.2, quatFromAxisAngle([1, 0, 0], 0.7)], [0.5, quatFromAxisAngle([1, 0, 0], 0.3)], [0.8, quatFromAxisAngle([1, 0, 0], 0.6)], [1, IDENTITY]]),
      rotChannel(4, 0.6, [[0, IDENTITY], [0.3, quatFromAxisAngle([1, 0, 0], -0.8)], [1, IDENTITY]]),
      rotChannel(7, 0.6, [[0, IDENTITY], [0.3, quatFromAxisAngle([1, 0, 0], -0.8)], [1, IDENTITY]]),
    ],
  };
  const fall: AnimationClip = {
    name: 'fall', duration: 0.5,
    channels: [
      rotChannel(10, 0.5, swingKeys(0.25, 0)),
      rotChannel(13, 0.5, swingKeys(0.25, 0.5)),
      rotChannel(4, 0.5, [[0, quatFromAxisAngle([0, 0, 1], 0.9)], [1, quatFromAxisAngle([0, 0, 1], 0.9)]]),
      rotChannel(7, 0.5, [[0, quatFromAxisAngle([0, 0, 1], -0.9)], [1, quatFromAxisAngle([0, 0, 1], -0.9)]]),
      { joint: 0, path: 'translation', times: [0, 0.5], values: [0, 0.95, 0, 0, 0.95, 0.4] },
    ],
  };
  return [idle, walk, run, jump, fall];
}

// ---- robot (quadruped, 11 joints) ------------------------------------------
// 0 root 1 body 2 head 3 antenna | legs: 4 FLu 5 FLl, 6 FRu 7 FRl, 8 BLu 9 BLl, 10 BRu 11 BRl (12 joints)

function robotHierarchy(): JointDef[] {
  const j = (name: string, parent: number, t: [number, number, number]): JointDef => ({ name, parent, translation: t, rotation: IDENTITY });
  return [
    j('root', -1, [0, 0.55, 0]),
    j('body', 0, [0, 0.05, 0]),
    j('head', 1, [0, 0.08, 0.42]),
    j('antenna', 2, [0, 0.16, 0]),
    j('legFL', 1, [0.2, -0.08, 0.3]),
    j('shinFL', 4, [0, -0.26, 0]),
    j('legFR', 1, [-0.2, -0.08, 0.3]),
    j('shinFR', 6, [0, -0.26, 0]),
    j('legBL', 1, [0.2, -0.08, -0.3]),
    j('shinBL', 8, [0, -0.26, 0]),
    j('legBR', 1, [-0.2, -0.08, -0.3]),
    j('shinBR', 10, [0, -0.26, 0]),
  ];
}

function robotBoxes(): BoxSpec[] {
  const METAL = 0, ACCENT = 1, DARK = 2;
  const boxes: BoxSpec[] = [
    { center: [0, 0.6, 0], size: [0.5, 0.3, 0.85], joint: 1, material: METAL },
    { center: [0, 0.72, 0], size: [0.3, 0.06, 0.5], joint: 1, material: ACCENT },
    { center: [0, 0.68, 0.55], size: [0.34, 0.26, 0.3], joint: 2, material: METAL },
    { center: [0, 0.68, 0.72], size: [0.2, 0.08, 0.03], joint: 2, material: ACCENT },
    { center: [0, 0.92, 0.55], size: [0.04, 0.22, 0.04], joint: 3, material: DARK },
    { center: [0, 1.05, 0.55], size: [0.09, 0.09, 0.09], joint: 3, material: ACCENT },
  ];
  const legs: [number, number, number, number][] = [
    [4, 5, 0.2, 0.3], [6, 7, -0.2, 0.3], [8, 9, 0.2, -0.3], [10, 11, -0.2, -0.3],
  ];
  for (const [upper, lower, x, z] of legs) {
    boxes.push({ center: [x, 0.39, z], size: [0.11, 0.26, 0.11], joint: upper, material: DARK });
    boxes.push({ center: [x, 0.13, z], size: [0.09, 0.26, 0.09], joint: lower, material: METAL });
    boxes.push({ center: [x, 0.02, z + 0.03], size: [0.12, 0.05, 0.18], joint: lower, material: ACCENT });
  }
  return boxes;
}

function robotClips(): AnimationClip[] {
  const idle: AnimationClip = {
    name: 'idle', duration: 2.4,
    channels: [
      rotChannel(2, 2.4, swingKeys(0.08, 0, [0, 1, 0])),
      rotChannel(3, 2.4, swingKeys(0.12, 0.25, [0, 0, 1])),
      { joint: 0, path: 'translation', times: [0, 1.2, 2.4], values: [0, 0.55, 0, 0, 0.56, 0, 0, 0.55, 0] },
    ],
  };
  const period = 0.7;
  const walk: AnimationClip = {
    name: 'walk', duration: period,
    channels: [
      rootTrack(period, 1.05, 0.015, 0.55),
      rotChannel(4, period, swingKeys(0.5, 0)),
      rotChannel(10, period, swingKeys(0.5, 0)),
      rotChannel(6, period, swingKeys(0.5, 0.5)),
      rotChannel(8, period, swingKeys(0.5, 0.5)),
      rotChannel(5, period, swingKeys(0.3, 0.15)),
      rotChannel(11, period, swingKeys(0.3, 0.15)),
      rotChannel(7, period, swingKeys(0.3, 0.65)),
      rotChannel(9, period, swingKeys(0.3, 0.65)),
      rotChannel(2, period, swingKeys(0.05, 0)),
    ],
  };
  return [idle, walk];
}

// ---- main -------------------------------------------------------------------

const outDir = path.resolve(process.cwd(), 'samples/g3-animation/assets');
fs.mkdirSync(outDir, { recursive: true });

const hero = buildMesh('g3-hero', heroHierarchy(), heroBoxes(), [
  { name: 'suit', baseColor: [0.1, 0.55, 0.6, 1], metallic: 0.1, roughness: 0.7 },
  { name: 'skin', baseColor: [0.92, 0.72, 0.55, 1], metallic: 0, roughness: 0.8 },
  { name: 'dark', baseColor: [0.16, 0.17, 0.22, 1], metallic: 0.2, roughness: 0.6 },
  { name: 'accent', baseColor: [0.95, 0.45, 0.15, 1], metallic: 0.1, roughness: 0.5 },
], heroClips());

const robot = buildMesh('g3-robot', robotHierarchy(), robotBoxes(), [
  { name: 'metal', baseColor: [0.62, 0.66, 0.72, 1], metallic: 0.85, roughness: 0.35 },
  { name: 'accent', baseColor: [0.95, 0.55, 0.12, 1], metallic: 0.3, roughness: 0.5 },
  { name: 'dark', baseColor: [0.2, 0.21, 0.26, 1], metallic: 0.6, roughness: 0.5 },
], robotClips());

const manifest: Record<string, unknown> = { generator: 'tools/generate-g3-characters.mts', assets: {} };
for (const [file, mesh] of [['hero.glb', hero], ['robot.glb', robot]] as const) {
  const bytes = writeGlb(mesh);
  const info = inspectGltfAnimation(bytes);
  if (info.errors.length > 0) throw new Error(`${file} failed inspection: ${info.errors.join('; ')}`);
  fs.writeFileSync(path.join(outDir, file), bytes);
  (manifest['assets'] as Record<string, unknown>)[file] = {
    sha256: createHash('sha256').update(bytes).digest('hex'),
    bytes: bytes.length,
    joints: info.skins[0]?.joints,
    jointNames: info.skins[0]?.jointNames,
    clips: info.clips.map((c) => ({ name: c.name, duration: c.duration, hasRootMotion: !!c.rootTrack })),
    provenance: 'original procedural generation (this script); no external assets',
  };
  console.log(`${file}: ${bytes.length} bytes, ${info.skins[0]?.joints} joints, clips ${info.clips.map((c) => c.name).join('/')}`);
}
fs.writeFileSync(path.join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2));
console.log('manifest written');
