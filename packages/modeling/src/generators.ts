// M36 parametric generators (review #13): the module's primary, real
// generation source. Local, deterministic (same params -> same bytes),
// production-spec output (manifold solids, complete UVs, PBR slots,
// bottom-center origin in meters). Every generator must pass the quality
// gate with zero errors — enforced by tests, not by assertion here.
//
// Honest scope: these are parametric/procedural generators, NOT neural
// text-to-3d. The 3D Provider API slot stays PARTIALLY VERIFIED.
import { MeshBuilder, computeSmoothNormals, mergeMeshes, normalizeOrigin, rngFromSeed, weldVertices, type MaterialSlot, type MeshData, type TextureImage } from './mesh.js';
import { proceduralTexture } from './materials.js';
import { swingClip } from './gltf.js';

export interface GeneratorParam {
  name: string;
  kind: 'number' | 'enum' | 'boolean';
  label: string;
  default: number | string | boolean;
  min?: number;
  max?: number;
  options?: string[];
}

export interface GeneratorDef {
  id: string;
  displayName: string;
  category: 'building' | 'furniture' | 'prop' | 'vegetation' | 'rock';
  description: string;
  params: GeneratorParam[];
  generate(params: Record<string, string | number | boolean>): MeshData;
}

function num(params: Record<string, string | number | boolean>, name: string, def: number): number {
  const v = params[name];
  return typeof v === 'number' && Number.isFinite(v) ? v : def;
}
function str(params: Record<string, string | number | boolean>, name: string, def: string): string {
  const v = params[name];
  return typeof v === 'string' && v ? v : def;
}
function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}

/** Atlas cell helper: grid of cols x rows cells, index -> [u0,v0,u1,v1]. */
function cells(cols: number, rows: number): (i: number) => [number, number, number, number] {
  return (i: number) => {
    const col = i % cols;
    const row = Math.floor(i / cols) % rows;
    return [col / cols, row / rows, (col + 1) / cols, (row + 1) / rows];
  };
}

function mat(name: string, baseColor: [number, number, number, number], metallic: number, roughness: number, tex?: TextureImage, extra: Partial<MaterialSlot> = {}): MaterialSlot {
  return {
    name, baseColor, metallic, roughness,
    ...(tex ? { textures: { baseColor: tex.id } } : {}),
    uvMode: 'atlas',
    ...extra,
  };
}

// ---- building ---------------------------------------------------------------

const houseGenerator: GeneratorDef = {
  id: 'house',
  displayName: 'House (parametric)',
  category: 'building',
  description: 'Parametric house: walls, gable/flat roof, door, windows, chimney. Production-spec output.',
  params: [
    { name: 'width', kind: 'number', label: 'Width (m)', default: 6, min: 3, max: 20 },
    { name: 'depth', kind: 'number', label: 'Depth (m)', default: 5, min: 3, max: 20 },
    { name: 'wallHeight', kind: 'number', label: 'Wall height (m)', default: 3, min: 2.2, max: 12 },
    { name: 'roofHeight', kind: 'number', label: 'Roof height (m)', default: 1.8, min: 0, max: 6 },
    { name: 'roofStyle', kind: 'enum', label: 'Roof style', default: 'gable', options: ['gable', 'flat'] },
    { name: 'windows', kind: 'number', label: 'Windows per long side', default: 2, min: 0, max: 6 },
    { name: 'seed', kind: 'number', label: 'Seed', default: 1, min: 0, max: 99999 },
  ],
  generate(params) {
    const w = clamp(num(params, 'width', 6), 3, 20);
    const d = clamp(num(params, 'depth', 5), 3, 20);
    const wh = clamp(num(params, 'wallHeight', 3), 2.2, 12);
    const rh = clamp(num(params, 'roofHeight', 1.8), 0, 6);
    const roofStyle = str(params, 'roofStyle', 'gable');
    const winCount = Math.round(clamp(num(params, 'windows', 2), 0, 6));
    const seed = String(Math.round(num(params, 'seed', 1)));
    const wallTex = proceduralTexture('plaster', { seed: `house-wall-${seed}` });
    const roofTex = proceduralTexture('stone', { seed: `house-roof-${seed}`, tint: [0.55, 0.5, 0.5] });
    const woodTex = proceduralTexture('wood', { seed: `house-wood-${seed}` });
    const materials = [
      mat('wall', [1, 1, 1, 1], 0, 0.9, wallTex),
      mat('roof', [1, 1, 1, 1], 0, 0.85, roofTex),
      mat('wood', [1, 1, 1, 1], 0, 0.75, woodTex),
      mat('glass', [0.25, 0.35, 0.45, 1], 0.1, 0.15),
      mat('stone', [1, 1, 1, 1], 0, 0.95, roofTex),
    ];
    const cell = cells(4, 4);
    const b = new MeshBuilder();
    // foundation slab
    b.beginSolid('foundation'); b.beginGroup('foundation', 4);
    b.box(0, 0.15, 0, w + 0.4, 0.3, d + 0.4, cell(0));
    // walls
    b.beginSolid('walls'); b.beginGroup('walls', 0);
    b.box(0, 0.3 + wh / 2, 0, w, wh, d, cell(1));
    // roof
    b.beginSolid('roof'); b.beginGroup('roof', 1);
    if (roofStyle === 'flat' || rh <= 0.01) {
      b.box(0, 0.3 + wh + 0.12, 0, w + 0.5, 0.24, d + 0.5, cell(2));
    } else {
      b.prismRoof(0, 0.3 + wh, 0, w + 0.6, rh, d + 0.6, cell(2));
    }
    // door (proud of front wall, own solid)
    b.beginSolid('door'); b.beginGroup('door', 2);
    b.box(0, 0.3 + 1.05, d / 2 + 0.04, 1.0, 2.1, 0.08, cell(3));
    // windows front/back
    const winY = 0.3 + wh * 0.55;
    for (let side = 0; side < 2; side++) {
      const z = side === 0 ? d / 2 + 0.03 : -d / 2 - 0.03;
      for (let i = 0; i < winCount; i++) {
        const x = winCount === 1 ? 0 : -w / 2 + (w / (winCount + 1)) * (i + 1);
        if (side === 0 && Math.abs(x) < 0.8) continue; // keep door clear
        b.beginSolid(`window-${side}-${i}`); b.beginGroup('window', 3);
        b.box(x, winY, z, 0.9, 1.1, 0.06, cell(4 + side * 6 + i));
      }
    }
    // chimney
    if (roofStyle === 'gable' && rh > 0.01) {
      b.beginSolid('chimney'); b.beginGroup('chimney', 4);
      b.box(w * 0.28, 0.3 + wh + rh * 0.75, 0, 0.5, rh * 0.9 + 0.6, 0.5, cell(15));
    }
    const mesh = b.build(`house-${seed}`, materials, [wallTex, roofTex, woodTex]);
    return normalizeOrigin(mesh);
  },
};

// ---- furniture ---------------------------------------------------------------

const furnitureGenerator: GeneratorDef = {
  id: 'furniture',
  displayName: 'Furniture (parametric)',
  category: 'furniture',
  description: 'Parametric furniture: table, chair, crate variants.',
  params: [
    { name: 'variant', kind: 'enum', label: 'Variant', default: 'table', options: ['table', 'chair', 'crate'] },
    { name: 'scale', kind: 'number', label: 'Scale', default: 1, min: 0.5, max: 2.5 },
    { name: 'seed', kind: 'number', label: 'Seed', default: 1, min: 0, max: 99999 },
  ],
  generate(params) {
    const variant = str(params, 'variant', 'table');
    const s = clamp(num(params, 'scale', 1), 0.5, 2.5);
    const seed = String(Math.round(num(params, 'seed', 1)));
    const woodTex = proceduralTexture('wood', { seed: `furniture-${seed}` });
    const materials = [mat('wood', [1, 1, 1, 1], 0, 0.7, woodTex), mat('wood-dark', [0.7, 0.6, 0.5, 1], 0, 0.8, woodTex)];
    const cell = cells(4, 4);
    const b = new MeshBuilder();
    if (variant === 'table') {
      b.beginSolid('top'); b.beginGroup('top', 0);
      b.box(0, 0.75 * s, 0, 1.4 * s, 0.06 * s, 0.9 * s, cell(0));
      const lx = 0.62 * s, lz = 0.37 * s;
      [[-lx, -lz], [lx, -lz], [-lx, lz], [lx, lz]].forEach(([x, z], i) => {
        b.beginSolid(`leg-${i}`); b.beginGroup('legs', 1);
        b.box(x!, 0.36 * s, z!, 0.07 * s, 0.72 * s, 0.07 * s, cell(1 + i));
      });
      b.beginSolid('apron'); b.beginGroup('apron', 1);
      b.box(0, 0.66 * s, 0, 1.24 * s, 0.1 * s, 0.74 * s, cell(5));
    } else if (variant === 'chair') {
      b.beginSolid('seat'); b.beginGroup('seat', 0);
      b.box(0, 0.45 * s, 0, 0.45 * s, 0.05 * s, 0.45 * s, cell(0));
      const l = 0.19 * s;
      [[-l, -l], [l, -l], [-l, l], [l, l]].forEach(([x, z], i) => {
        b.beginSolid(`leg-${i}`); b.beginGroup('legs', 1);
        b.box(x!, 0.225 * s, z!, 0.05 * s, 0.45 * s, 0.05 * s, cell(1 + i));
      });
      b.beginSolid('back'); b.beginGroup('back', 0);
      b.box(0, 0.75 * s, -0.2 * s, 0.45 * s, 0.55 * s, 0.05 * s, cell(5));
    } else {
      // crate: body + edge frame
      b.beginSolid('body'); b.beginGroup('body', 0);
      b.box(0, 0.3 * s, 0, 0.6 * s, 0.6 * s, 0.6 * s, cell(0));
      const e = 0.28 * s, t = 0.06 * s;
      const frame: [number, number, number, number, number, number][] = [
        [0, 0.03 * s, e, 0.64 * s, t, t], [0, 0.03 * s, -e, 0.64 * s, t, t],
        [0, 0.57 * s, e, 0.64 * s, t, t], [0, 0.57 * s, -e, 0.64 * s, t, t],
        [e, 0.3 * s, 0, t, 0.6 * s, t], [-e, 0.3 * s, 0, t, 0.6 * s, t],
      ];
      frame.forEach(([x, y, z, sx, sy, sz], i) => {
        b.beginSolid(`frame-${i}`); b.beginGroup('frame', 1);
        b.box(x, y, z, sx, sy, sz, cell(1 + i));
      });
    }
    return normalizeOrigin(b.build(`${variant}-${seed}`, materials, [woodTex]));
  },
};

// ---- props -------------------------------------------------------------------

const propGenerator: GeneratorDef = {
  id: 'prop',
  displayName: 'Prop (parametric)',
  category: 'prop',
  description: 'Parametric props: barrel (lathe), lantern (emissive), fence run.',
  params: [
    { name: 'variant', kind: 'enum', label: 'Variant', default: 'barrel', options: ['barrel', 'lantern', 'fence'] },
    { name: 'size', kind: 'number', label: 'Size (m)', default: 0.9, min: 0.3, max: 3 },
    { name: 'seed', kind: 'number', label: 'Seed', default: 1, min: 0, max: 99999 },
  ],
  generate(params) {
    const variant = str(params, 'variant', 'barrel');
    const size = clamp(num(params, 'size', 0.9), 0.3, 3);
    const seed = String(Math.round(num(params, 'seed', 1)));
    const woodTex = proceduralTexture('wood', { seed: `prop-${seed}` });
    const metalTex = proceduralTexture('metal', { seed: `prop-metal-${seed}` });
    const cell = cells(4, 4);
    const b = new MeshBuilder();
    let materials: MaterialSlot[];
    if (variant === 'barrel') {
      materials = [mat('wood', [1, 1, 1, 1], 0, 0.75, woodTex), mat('iron', [0.35, 0.35, 0.38, 1], 0.85, 0.45, metalTex)];
      const r = size * 0.32;
      b.beginSolid('body'); b.beginGroup('body', 0);
      b.lathe(0, 0, [
        [0, 0], [r * 0.82, 0], [r * 0.95, size * 0.18], [r, size * 0.5],
        [r * 0.95, size * 0.82], [r * 0.82, size], [0, size],
      ], 20, cell(0));
      for (const [i, y] of [size * 0.16, size * 0.84].entries()) {
        b.beginSolid(`hoop-${i}`); b.beginGroup('hoops', 1);
        // Closed rectangular ring band (manifold), radius follows barrel bulge.
        const hr = r * 0.985;
        const hh = size * 0.025;
        b.lathe(0, 0, [
          [hr * 0.96, y - hh], [hr, y - hh], [hr, y + hh], [hr * 0.96, y + hh], [hr * 0.96, y - hh],
        ], 20, cell(1 + i));
      }
    } else if (variant === 'lantern') {
      materials = [
        mat('iron', [0.3, 0.3, 0.33, 1], 0.8, 0.5, metalTex),
        mat('glass-glow', [1, 0.85, 0.55, 1], 0, 0.3, undefined, { emissive: [1, 0.72, 0.3] }),
      ];
      const w = size * 0.42;
      b.beginSolid('base'); b.beginGroup('frame', 0);
      b.box(0, size * 0.04, 0, w, size * 0.08, w, cell(0));
      b.beginSolid('glass'); b.beginGroup('glass', 1);
      b.cylinder(0, size * 0.5, 0, w * 0.36, size * 0.72, 12, { cell: cell(1) });
      b.beginSolid('cap'); b.beginGroup('frame', 0);
      b.cylinder(0, size * 0.92, 0, w * 0.55, size * 0.14, 12, { radiusTop: w * 0.12, cell: cell(2) });
      const post = w * 0.44;
      [[-post, -post], [post, -post], [-post, post], [post, post]].forEach(([x, z], i) => {
        b.beginSolid(`post-${i}`); b.beginGroup('frame', 0);
        b.box(x!, size * 0.5, z!, size * 0.045, size * 0.84, size * 0.045, cell(3 + i));
      });
    } else {
      materials = [mat('wood', [1, 1, 1, 1], 0, 0.8, woodTex)];
      const posts = 4;
      const spacing = size;
      for (let i = 0; i < posts; i++) {
        const x = (i - (posts - 1) / 2) * spacing;
        b.beginSolid(`post-${i}`); b.beginGroup('posts', 0);
        b.box(x, 0.55, 0, 0.1, 1.1, 0.1, cell(i));
      }
      for (const [i, y] of [0.35, 0.8].entries()) {
        b.beginSolid(`rail-${i}`); b.beginGroup('rails', 0);
        b.box(0, y, 0.06, spacing * (posts - 1) + 0.1, 0.09, 0.04, cell(4 + i));
      }
    }
    return normalizeOrigin(b.build(`${variant}-${seed}`, materials, [woodTex, metalTex]));
  },
};

// ---- vegetation ---------------------------------------------------------------

function displacedSphere(radius: number, seed: string, amp: number, detail: number): MeshData {
  // Lat-long sphere, radially displaced by seeded noise, smooth normals.
  const rng = rngFromSeed(seed);
  const latSegs = detail, lonSegs = detail * 2;
  const positions: number[] = [];
  const uvs: number[] = [];
  const indices: number[] = [];
  // Continuous trigonometric noise (hash noise is discontinuous and can
  // invert triangles at high displacement amplitudes).
  const waves = Array.from({ length: 6 }, () => ({
    fx: 1.5 + rng() * 4, fy: 1.5 + rng() * 4, fz: 1.5 + rng() * 4,
    px: rng() * Math.PI * 2, py: rng() * Math.PI * 2, pz: rng() * Math.PI * 2,
    amp: 0.4 + rng() * 0.6,
  }));
  const noiseAt = (x: number, y: number, z: number) => {
    let s = 0, tot = 0;
    for (const w of waves) {
      s += w.amp * Math.sin(x * w.fx + w.px) * Math.sin(y * w.fy + w.py) * Math.sin(z * w.fz + w.pz);
      tot += w.amp;
    }
    return 0.5 + 0.5 * (s / tot);
  };
  const vert = (lat: number, lon: number): number => {
    const phi = (lat / latSegs) * Math.PI;
    const theta = (lon / lonSegs) * Math.PI * 2;
    const dir = { x: Math.sin(phi) * Math.cos(theta), y: Math.cos(phi), z: Math.sin(phi) * Math.sin(theta) };
    const n = noiseAt(dir.x * 2, dir.y * 2, dir.z * 2);
    const r = radius * (1 + (n - 0.5) * 2 * amp);
    positions.push(dir.x * r, dir.y * r, dir.z * r);
    uvs.push(lon / lonSegs, lat / latSegs);
    return positions.length / 3 - 1;
  };
  const grid: number[][] = [];
  for (let lat = 0; lat <= latSegs; lat++) {
    const row: number[] = [];
    for (let lon = 0; lon <= lonSegs; lon++) row.push(vert(lat, lon));
    grid.push(row);
  }
  for (let lat = 0; lat < latSegs; lat++) {
    for (let lon = 0; lon < lonSegs; lon++) {
      const a = grid[lat]![lon]!, b = grid[lat]![lon + 1]!, c = grid[lat + 1]![lon + 1]!, d = grid[lat + 1]![lon]!;
      if (lat === 0) indices.push(a, c, d);
      else if (lat === latSegs - 1) indices.push(a, b, c);
      else indices.push(a, b, c, a, c, d);
    }
  }
  const mesh: MeshData = {
    name: 'sphere',
    positions: new Float32Array(positions),
    uvs: new Float32Array(uvs),
    indices: new Uint32Array(indices),
    groups: [{ name: 'body', materialIndex: 0, triangleStart: 0, triangleCount: indices.length / 3 }],
    solids: [{ name: 'sphere', triangleStart: 0, triangleCount: indices.length / 3 }],
    materials: [],
    textures: [],
  };
  return computeSmoothNormals(weldVertices(mesh, 1e-7));
}

function translateMesh(mesh: MeshData, dx: number, dy: number, dz: number, sx = 1, sy = 1, sz = 1): MeshData {
  const positions = new Float32Array(mesh.positions);
  for (let i = 0; i < positions.length; i += 3) {
    positions[i] = positions[i]! * sx + dx;
    positions[i + 1] = positions[i + 1]! * sy + dy;
    positions[i + 2] = positions[i + 2]! * sz + dz;
  }
  // Recompute normals after non-uniform scale.
  return computeSmoothNormals({ ...mesh, positions });
}

const vegetationGenerator: GeneratorDef = {
  id: 'vegetation',
  displayName: 'Vegetation (parametric)',
  category: 'vegetation',
  description: 'Parametric vegetation: tree (lathe trunk + foliage clusters), bush.',
  params: [
    { name: 'variant', kind: 'enum', label: 'Variant', default: 'tree', options: ['tree', 'bush'] },
    { name: 'height', kind: 'number', label: 'Height (m)', default: 4, min: 0.5, max: 15 },
    { name: 'seed', kind: 'number', label: 'Seed', default: 1, min: 0, max: 99999 },
  ],
  generate(params) {
    const variant = str(params, 'variant', 'tree');
    const height = clamp(num(params, 'height', 4), 0.5, 15);
    const seed = String(Math.round(num(params, 'seed', 1)));
    const rng = rngFromSeed(`veg-${seed}`);
    const barkTex = proceduralTexture('wood', { seed: `bark-${seed}`, tint: [0.6, 0.5, 0.42] });
    const leafTex = proceduralTexture('foliage', { seed: `leaf-${seed}` });
    const materials = [
      { ...mat('bark', [1, 1, 1, 1], 0, 0.9, barkTex), uvMode: 'tiling' as const },
      { ...mat('foliage', [1, 1, 1, 1], 0, 0.85, leafTex), uvMode: 'tiling' as const },
    ];
    const parts: MeshData[] = [];
    if (variant === 'bush') {
      const r = height * 0.5;
      const bush = translateMesh(displacedSphere(r, `bush-${seed}`, 0.18, 10), 0, r * 0.82, 0, 1, 0.78, 1);
      bush.materials = materials;
      bush.groups = [{ name: 'foliage', materialIndex: 1, triangleStart: 0, triangleCount: bush.indices.length / 3 }];
      bush.solids = [{ name: 'bush', triangleStart: 0, triangleCount: bush.indices.length / 3 }];
      parts.push(bush);
    } else {
      const trunkH = height * 0.55;
      const b = new MeshBuilder();
      b.beginSolid('trunk'); b.beginGroup('trunk', 0);
      const bend = (rng() - 0.5) * 0.2;
      b.lathe(0, 0, [
        [0, 0], [height * 0.055, 0], [height * 0.045, trunkH * 0.4],
        [height * 0.03, trunkH * 0.75], [height * 0.012, trunkH], [0, trunkH],
      ], 10, [0, 0, 0.5, 1]);
      const trunk = b.build('trunk', materials, [barkTex, leafTex]);
      // apply bend
      for (let i = 0; i < trunk.positions.length; i += 3) {
        const y = trunk.positions[i + 1]!;
        trunk.positions[i]! += bend * (y / trunkH) * (y / trunkH);
      }
      parts.push(computeSmoothNormals(trunk));
      const clusters = 3 + Math.floor(rng() * 3);
      for (let i = 0; i < clusters; i++) {
        const r = height * (0.16 + rng() * 0.1);
        const cx = bend + (rng() - 0.5) * height * 0.3;
        const cy = trunkH + height * 0.12 + rng() * height * 0.22;
        const cz = (rng() - 0.5) * height * 0.3;
        const blob = translateMesh(displacedSphere(r, `leaf-${seed}-${i}`, 0.22, 9), cx, cy, cz);
        blob.materials = materials;
        blob.groups = [{ name: 'foliage', materialIndex: 1, triangleStart: 0, triangleCount: blob.indices.length / 3 }];
        blob.solids = [{ name: `foliage-${i}`, triangleStart: 0, triangleCount: blob.indices.length / 3 }];
        parts.push(blob);
      }
    }
    const merged = mergeMeshes(`${variant}-${seed}`, parts);
    merged.textures = [barkTex, leafTex];
    return normalizeOrigin(merged);
  },
};

// ---- rock ----------------------------------------------------------------------

const rockGenerator: GeneratorDef = {
  id: 'rock',
  displayName: 'Rock (parametric)',
  category: 'rock',
  description: 'Parametric rock: displaced sphere with flattened base.',
  params: [
    { name: 'size', kind: 'number', label: 'Size (m)', default: 1.2, min: 0.2, max: 8 },
    { name: 'roughness', kind: 'number', label: 'Displacement', default: 0.22, min: 0.02, max: 0.45 },
    { name: 'seed', kind: 'number', label: 'Seed', default: 1, min: 0, max: 99999 },
  ],
  generate(params) {
    const size = clamp(num(params, 'size', 1.2), 0.2, 8);
    const rough = clamp(num(params, 'roughness', 0.22), 0.02, 0.45);
    const seed = String(Math.round(num(params, 'seed', 1)));
    const stoneTex = proceduralTexture('stone', { seed: `rock-${seed}` });
    const materials = [mat('stone', [1, 1, 1, 1], 0, 0.95, stoneTex)];
    const r = size * 0.5;
    const rock = translateMesh(displacedSphere(r, `rock-${seed}`, rough, 12), 0, r * 0.62, 0, 1, 0.72, 0.88);
    rock.materials = materials;
    rock.textures = [stoneTex];
    rock.groups = [{ name: 'body', materialIndex: 0, triangleStart: 0, triangleCount: rock.indices.length / 3 }];
    rock.solids = [{ name: 'rock', triangleStart: 0, triangleCount: rock.indices.length / 3 }];
    rock.name = `rock-${seed}`;
    return normalizeOrigin(rock);
  },
};

// ---- animated assets (skeleton + procedural clips) --------------------------------

function assignSkin(mesh: MeshData, hierarchy: NonNullable<MeshData['skin']>['hierarchy'], weightFn: (x: number, y: number, z: number) => [number, number][]): MeshData {
  const n = mesh.positions.length / 3;
  const joints = new Uint16Array(n * 4);
  const weights = new Float32Array(n * 4);
  for (let v = 0; v < n; v++) {
    const pairs = weightFn(mesh.positions[v * 3]!, mesh.positions[v * 3 + 1]!, mesh.positions[v * 3 + 2]!).slice(0, 4);
    const sum = pairs.reduce((s, p) => s + p[1], 0) || 1;
    pairs.forEach(([j, w], k) => {
      joints[v * 4 + k] = j;
      weights[v * 4 + k] = w / sum;
    });
  }
  mesh.skin = { hierarchy, joints, weights };
  return mesh;
}

const bannerGenerator: GeneratorDef = {
  id: 'banner',
  displayName: 'Banner (skinned, animated)',
  category: 'prop',
  description: 'Skinned cloth banner on a pole with a procedural wave clip. Open shell (declared).',
  params: [
    { name: 'width', kind: 'number', label: 'Width (m)', default: 1.2, min: 0.5, max: 3 },
    { name: 'height', kind: 'number', label: 'Height (m)', default: 1.6, min: 0.8, max: 4 },
    { name: 'seed', kind: 'number', label: 'Seed', default: 1, min: 0, max: 99999 },
  ],
  generate(params) {
    const w = clamp(num(params, 'width', 1.2), 0.5, 3);
    const h = clamp(num(params, 'height', 1.6), 0.8, 4);
    const seed = String(Math.round(num(params, 'seed', 1)));
    const clothTex = proceduralTexture('checker', { seed: `banner-${seed}`, tint: [0.85, 0.3, 0.25] });
    const woodTex = proceduralTexture('wood', { seed: `banner-pole-${seed}` });
    const materials = [
      { ...mat('cloth', [1, 1, 1, 1], 0, 0.9, clothTex), uvMode: 'tiling' as const },
      mat('wood', [1, 1, 1, 1], 0, 0.8, woodTex),
    ];
    const b = new MeshBuilder();
    const top = h;
    const clothBottom = h * 0.25;
    const segX = 8, segY = 6;
    b.beginSolid('cloth'); b.beginGroup('cloth', 0);
    const grid: number[][] = [];
    for (let iy = 0; iy <= segY; iy++) {
      const row: number[] = [];
      for (let ix = 0; ix <= segX; ix++) {
        const x = -w / 2 + (ix / segX) * w;
        const y = clothBottom + (iy / segY) * (top - clothBottom);
        row.push(b.vertex({ x, y, z: 0 }, { x: 0, y: 0, z: 1 }, [ix / segX, iy / segY]));
      }
      grid.push(row);
    }
    for (let iy = 0; iy < segY; iy++) {
      for (let ix = 0; ix < segX; ix++) {
        b.quad(grid[iy]![ix]!, grid[iy]![ix + 1]!, grid[iy + 1]![ix + 1]!, grid[iy + 1]![ix]!);
      }
    }
    b.beginSolid('pole'); b.beginGroup('pole', 1);
    b.cylinder(0, top + 0.03, 0, 0.03, w + 0.3, 10, { cell: [0, 0, 0.25, 0.25] });
    // rotate pole to horizontal: rebuild via box instead for simplicity of orientation
    const mesh = b.build(`banner-${seed}`, materials, [clothTex, woodTex]);
    // Rotate the pole solid (last solid) 90° around Z so it lies along X.
    const pole = mesh.solids!.find((s) => s.name === 'pole')!;
    const poleVerts = new Set<number>();
    for (let t = pole.triangleStart; t < pole.triangleStart + pole.triangleCount; t++) {
      for (let k = 0; k < 3; k++) poleVerts.add(mesh.indices[t * 3 + k]!);
    }
    for (const v of poleVerts) {
      const x = mesh.positions[v * 3]!, y = mesh.positions[v * 3 + 1]!;
      mesh.positions[v * 3] = -(y - (top + 0.03));
      mesh.positions[v * 3 + 1] = top + 0.03 + x;
      if (mesh.normals) {
        const nx = mesh.normals[v * 3]!, ny = mesh.normals[v * 3 + 1]!;
        mesh.normals[v * 3] = -ny;
        mesh.normals[v * 3 + 1] = nx;
      }
    }
    mesh.declaredOpen = true;
    const hierarchy = [
      { name: 'root', parent: -1, translation: [0, top, 0] as [number, number, number], rotation: [0, 0, 0, 1] as [number, number, number, number] },
      { name: 'cloth-left', parent: 0, translation: [-w / 2, 0, 0] as [number, number, number], rotation: [0, 0, 0, 1] as [number, number, number, number] },
      { name: 'cloth-mid', parent: 0, translation: [0, 0, 0] as [number, number, number], rotation: [0, 0, 0, 1] as [number, number, number, number] },
      { name: 'cloth-right', parent: 0, translation: [w / 2, 0, 0] as [number, number, number], rotation: [0, 0, 0, 1] as [number, number, number, number] },
    ];
    assignSkin(mesh, hierarchy, (x, y) => {
      if (y > top - 0.01) return [[0, 1]]; // pole + top row stay put
      const fx = (x + w / 2) / w; // 0..1
      const sway = 1 - (y - clothBottom) / (top - clothBottom); // more sway at bottom
      const pairs: [number, number][] = [];
      const centers = [0, 0.5, 1];
      centers.forEach((c, i) => {
        const wgt = Math.max(0, 1 - Math.abs(fx - c) * 2) * (0.3 + sway * 0.7);
        if (wgt > 0.01) pairs.push([i + 1, wgt]);
      });
      pairs.push([0, 0.15]);
      return pairs;
    });
    const wave = swingClip('wave', 2, [1, 0, 0], 0.22, 2.4);
    const waveL = swingClip('wave', 1, [1, 0, 0], 0.16, 2.4);
    const waveR = swingClip('wave', 3, [1, 0, 0], 0.28, 2.4);
    mesh.animations = [{ name: 'wave', duration: 2.4, channels: [...waveL.channels, ...wave.channels, ...waveR.channels] }];
    return normalizeOrigin(mesh);
  },
};

const doorGenerator: GeneratorDef = {
  id: 'door',
  displayName: 'Door (skinned hinge, animated)',
  category: 'building',
  description: 'Door panel skinned to a hinge joint with a procedural open/close clip, plus frame.',
  params: [
    { name: 'width', kind: 'number', label: 'Width (m)', default: 0.95, min: 0.6, max: 1.6 },
    { name: 'height', kind: 'number', label: 'Height (m)', default: 2.1, min: 1.6, max: 3 },
    { name: 'seed', kind: 'number', label: 'Seed', default: 1, min: 0, max: 99999 },
  ],
  generate(params) {
    const w = clamp(num(params, 'width', 0.95), 0.6, 1.6);
    const h = clamp(num(params, 'height', 2.1), 1.6, 3);
    const seed = String(Math.round(num(params, 'seed', 1)));
    const woodTex = proceduralTexture('wood', { seed: `door-${seed}` });
    const materials = [mat('wood', [1, 1, 1, 1], 0, 0.75, woodTex), mat('iron', [0.3, 0.3, 0.33, 1], 0.85, 0.4)];
    const cell = cells(4, 4);
    const b = new MeshBuilder();
    const postW = 0.09;
    b.beginSolid('frame-left'); b.beginGroup('frame', 0);
    b.box(-w / 2 - postW / 2 - 0.005, h / 2, 0, postW, h + 0.1, 0.12, cell(0));
    b.beginSolid('frame-right'); b.beginGroup('frame', 0);
    b.box(w / 2 + postW / 2 + 0.005, h / 2, 0, postW, h + 0.1, 0.12, cell(1));
    b.beginSolid('frame-top'); b.beginGroup('frame', 0);
    b.box(0, h + 0.05, 0, w + postW * 2 + 0.01, 0.1, 0.12, cell(2));
    b.beginSolid('panel'); b.beginGroup('panel', 0);
    b.box(0, h / 2, 0, w, h, 0.05, cell(3));
    b.beginSolid('handle'); b.beginGroup('handle', 1);
    b.box(w / 2 - 0.09, h * 0.48, 0.055, 0.05, 0.16, 0.06, cell(4));
    const mesh = b.build(`door-${seed}`, materials, [woodTex]);
    const hierarchy = [
      { name: 'root', parent: -1, translation: [0, 0, 0] as [number, number, number], rotation: [0, 0, 0, 1] as [number, number, number, number] },
      { name: 'hinge', parent: 0, translation: [-w / 2, 0, 0] as [number, number, number], rotation: [0, 0, 0, 1] as [number, number, number, number] },
    ];
    const panelVerts = new Set<number>();
    for (const s of mesh.solids!) {
      if (s.name === 'panel' || s.name === 'handle') {
        for (let t = s.triangleStart; t < s.triangleStart + s.triangleCount; t++) {
          for (let k = 0; k < 3; k++) panelVerts.add(mesh.indices[t * 3 + k]!);
        }
      }
    }
    const n = mesh.positions.length / 3;
    const joints = new Uint16Array(n * 4);
    const weights = new Float32Array(n * 4);
    for (let v = 0; v < n; v++) {
      joints[v * 4] = panelVerts.has(v) ? 1 : 0;
      weights[v * 4] = 1;
    }
    mesh.skin = { hierarchy, joints, weights };
    const openAngle = -1.75;
    const times = [0, 0.8, 1.6, 2.4, 3.2];
    const angles = [0, openAngle, openAngle, 0, 0];
    const values: number[] = [];
    for (const a of angles) values.push(0, Math.sin(a / 2), 0, Math.cos(a / 2));
    mesh.animations = [{ name: 'open-close', duration: 3.2, channels: [{ joint: 1, path: 'rotation', times, values }] }];
    return normalizeOrigin(mesh);
  },
};

export const GENERATORS: GeneratorDef[] = [houseGenerator, furnitureGenerator, propGenerator, vegetationGenerator, rockGenerator, bannerGenerator, doorGenerator];

export function generatorById(id: string): GeneratorDef | undefined {
  return GENERATORS.find((g) => g.id === id);
}

/** Validate + coerce params against a generator schema (unknown keys rejected). */
export function coerceParams(def: GeneratorDef, params: Record<string, string | number | boolean>): { ok: boolean; errors: string[]; coerced: Record<string, string | number | boolean> } {
  const errors: string[] = [];
  const coerced: Record<string, string | number | boolean> = {};
  const known = new Set(def.params.map((p) => p.name));
  for (const key of Object.keys(params)) {
    if (!known.has(key)) errors.push(`unknown parameter ${key} for generator ${def.id}`);
  }
  for (const p of def.params) {
    const raw = params[p.name] ?? p.default;
    if (p.kind === 'number') {
      const v = typeof raw === 'number' ? raw : Number(raw);
      if (!Number.isFinite(v)) { errors.push(`parameter ${p.name} must be a number`); continue; }
      if (p.min !== undefined && v < p.min) errors.push(`parameter ${p.name}=${v} below min ${p.min}`);
      if (p.max !== undefined && v > p.max) errors.push(`parameter ${p.name}=${v} above max ${p.max}`);
      coerced[p.name] = v;
    } else if (p.kind === 'enum') {
      const v = String(raw);
      if (p.options && !p.options.includes(v)) errors.push(`parameter ${p.name}=${v} not in [${p.options.join(', ')}]`);
      coerced[p.name] = v;
    } else {
      coerced[p.name] = raw === true || raw === 'true';
    }
  }
  return { ok: errors.length === 0, errors, coerced };
}
