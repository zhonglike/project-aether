// G2 2D core tests: coordinates, camera, sorting, sheets, frame
// animation (G3 state-machine reuse), tile collision (no tunneling),
// character controller, platforms, input latch residue.
import { describe, expect, it } from 'vitest';
import type { AnimStateMachineDef, SpriteSheetDef, TilemapData, TilesetDef } from '@aether/engine-core';
import {
  CharacterController, FrameAnimator, InputLatch, MovingPlatform, TilemapRuntime,
  assignRenderOrder, cameraViewRect, circlesOverlap, circleOverlapsAabb,
  clampCenterToBounds, followStep, frameUvRect, inspectSpriteSheet,
  moveAabb, moveCircle, ndcToWorld, pixelToWorld, sampleAnimFrame,
  screenPixelToWorld, tileCenter, tileUvRect, worldToNdc, worldToPixel,
  worldToScreenPixel, worldToTile, type Camera2DState,
} from '../src/index.js';

const TILESET: TilesetDef = {
  name: 'test', tileWidth: 32, tileHeight: 32, columns: 4,
  tiles: [
    { id: 1, solid: true, name: 'ground' },
    { id: 2, solid: true, name: 'wall' },
    { id: 3, solid: false, name: 'decor' },
  ],
};

function makeMap(rows: string[]): TilemapData {
  // Rows given top-first for readability; '#' solid ground, 'W' wall,
  // '.' decor (non-solid), ' ' empty. Converted to bottom-up storage.
  const height = rows.length;
  const width = rows[0]!.length;
  const tiles = new Array(width * height).fill(0);
  rows.forEach((row, ri) => {
    const ty = height - 1 - ri;
    [...row].forEach((ch, tx) => {
      tiles[ty * width + tx] = ch === '#' ? 1 : ch === 'W' ? 2 : ch === '.' ? 3 : 0;
    });
  });
  return { width, height, tileSize: 1, layers: [{ name: 'ground', collision: true, tiles }] };
}

describe('coordinates', () => {
  it('pixel<->world round trips', () => {
    expect(pixelToWorld(64)).toBe(2);
    expect(worldToPixel(2)).toBe(64);
    expect(worldToPixel(pixelToWorld(37, 16), 16)).toBeCloseTo(37, 12);
    expect(() => pixelToWorld(1, 0)).toThrow(/pixelsPerUnit/);
  });

  it('world<->tile with floor semantics and negative coords', () => {
    const o = { x: -5, y: -2 };
    expect(worldToTile({ x: -5, y: -2 }, o, 1)).toEqual({ tx: 0, ty: 0 });
    expect(worldToTile({ x: -4.2, y: -0.5 }, o, 1)).toEqual({ tx: 0, ty: 1 });
    expect(worldToTile({ x: -5.1, y: -2 }, o, 1)).toEqual({ tx: -1, ty: 0 });
    expect(tileCenter(0, 0, o, 1)).toEqual({ x: -4.5, y: -1.5 });
    const c = tileCenter(3, 2, o, 2);
    expect(worldToTile(c, o, 2)).toEqual({ tx: 3, ty: 2 });
  });

  it('frame UV rects: frame 0 top-left, v up', () => {
    expect(frameUvRect(0, 4, 2)).toEqual({ u0: 0, v0: 0.5, u1: 0.25, v1: 1 });
    expect(frameUvRect(5, 4, 2)).toEqual({ u0: 0.25, v0: 0, u1: 0.5, v1: 0.5 });
    expect(tileUvRect(1, 4, 2)).toEqual(frameUvRect(0, 4, 2));
    expect(() => frameUvRect(-1, 4, 2)).toThrow();
  });
});

describe('camera', () => {
  const cam: Camera2DState = { center: { x: 10, y: 5 }, viewHeight: 12, zoom: 2, aspect: 16 / 9 };

  it('ndc<->world and pixel<->world are exact inverses', () => {
    const w = ndcToWorld(cam, { x: 0.3, y: -0.7 });
    const back = worldToNdc(cam, w);
    expect(back.x).toBeCloseTo(0.3, 12);
    expect(back.y).toBeCloseTo(-0.7, 12);
    const vp = { width: 1280, height: 720 };
    const px = worldToScreenPixel(cam, { x: 12.5, y: 3.25 }, vp);
    const w2 = screenPixelToWorld(cam, px, vp);
    expect(w2.x).toBeCloseTo(12.5, 9);
    expect(w2.y).toBeCloseTo(3.25, 9);
    // Screen center is camera center; top-left pixel is up-left in world.
    expect(screenPixelToWorld(cam, { x: 640, y: 360 }, vp)).toEqual({ x: 10, y: 5 });
    const tl = screenPixelToWorld(cam, { x: 0, y: 0 }, vp);
    expect(tl.x).toBeLessThan(10);
    expect(tl.y).toBeGreaterThan(5);
  });

  it('view rect matches half extents', () => {
    const r = cameraViewRect(cam);
    expect(r.maxY - r.minY).toBeCloseTo(6, 12); // viewHeight/zoom
    expect(r.maxX - r.minX).toBeCloseTo(6 * (16 / 9), 9);
  });

  it('bounds clamp pins center when view exceeds bounds', () => {
    const bounds = { minX: 0, minY: 0, maxX: 4, maxY: 4 };
    const c = clampCenterToBounds({ x: 100, y: -50 }, { x: 5, y: 5 }, bounds);
    expect(c).toEqual({ x: 2, y: 2 });
    const c2 = clampCenterToBounds({ x: 100, y: 2 }, { x: 1, y: 1 }, bounds);
    expect(c2).toEqual({ x: 3, y: 2 });
  });

  it('follow: smoothing 0 snaps; smoothing converges deterministically', () => {
    const cfg = { smoothing: 0, offset: { x: 1, y: 2 }, bounds: null };
    expect(followStep(cam, { x: 20, y: 20 }, 1 / 60, cfg)).toEqual({ x: 21, y: 22 });
    const smooth = { smoothing: 0.5, offset: { x: 0, y: 0 }, bounds: null };
    let c = { ...cam };
    for (let i = 0; i < 600; i++) c = { ...c, center: followStep(c, { x: 20, y: 5 }, 1 / 60, smooth) };
    expect(c.center.x).toBeCloseTo(20, 6);
    // Frame-rate independence: 2 steps of 1/30 ≈ 4 steps of 1/60 (same total time).
    let a = { ...cam };
    let b = { ...cam };
    for (let i = 0; i < 2; i++) a = { ...a, center: followStep(a, { x: 20, y: 5 }, 1 / 30, smooth) };
    for (let i = 0; i < 4; i++) b = { ...b, center: followStep(b, { x: 20, y: 5 }, 1 / 60, smooth) };
    expect(a.center.x).toBeCloseTo(b.center.x, 9);
  });
});

describe('sorting', () => {
  it('layer, orderInLayer, ySort, stable id tiebreak', () => {
    const items = [
      { id: 'b', layer: 'Default', orderInLayer: 0, ySort: true, y: 5 },
      { id: 'a', layer: 'Default', orderInLayer: 0, ySort: true, y: 5 },
      { id: 'c', layer: 'Default', orderInLayer: 0, ySort: true, y: 2 },
      { id: 'd', layer: 'Background', orderInLayer: 99, ySort: false, y: 0 },
      { id: 'e', layer: 'Default', orderInLayer: -1, ySort: false, y: 0 },
      { id: 'f', layer: 'Zzz', orderInLayer: 0, ySort: false, y: 0 },
    ];
    const ordered = assignRenderOrder(items);
    expect(ordered.map((o) => o.id)).toEqual(['d', 'e', 'a', 'b', 'c', 'f']);
    expect(ordered.map((o) => o.renderOrder)).toEqual([0, 1, 2, 3, 4, 5]);
    // Deterministic regardless of input order.
    const shuffled = assignRenderOrder([...items].reverse());
    expect(shuffled.map((o) => o.id)).toEqual(ordered.map((o) => o.id));
  });
});

const SHEET: SpriteSheetDef = {
  frameWidth: 32, frameHeight: 32, columns: 4, rows: 2,
  animations: [
    { name: 'idle', frames: [0, 1], fps: 4, loop: true },
    { name: 'run', frames: [2, 3, 4, 5], fps: 8, loop: true },
    { name: 'jump', frames: [6], fps: 8, loop: false },
    { name: 'fall', frames: [7], fps: 8, loop: true },
  ],
};

const SM: AnimStateMachineDef = {
  initialState: 'idle',
  parameters: [
    { name: 'speed', type: 'float', default: 0 },
    { name: 'grounded', type: 'bool', default: true },
    { name: 'jump', type: 'trigger', default: false },
  ],
  states: [
    { name: 'idle', clip: 'idle', loop: true, blendIn: 0 },
    { name: 'run', clip: 'run', loop: true, blendIn: 0 },
    { name: 'jump', clip: 'jump', loop: false, blendIn: 0 },
    { name: 'fall', clip: 'fall', loop: true, blendIn: 0 },
  ],
  transitions: [
    { from: 'idle', to: 'run', conditions: [{ param: 'speed', op: '>', value: 0.1 }] },
    { from: 'run', to: 'idle', conditions: [{ param: 'speed', op: '<=', value: 0.1 }] },
    { from: '*', to: 'jump', conditions: [{ param: 'jump', op: '==', value: true }] },
    { from: 'jump', to: 'fall', conditions: [{ param: 'grounded', op: '==', value: false }], exitTime: 0.5 },
    { from: 'fall', to: 'idle', conditions: [{ param: 'grounded', op: '==', value: true }] },
  ],
};

describe('sprite sheets + frame animation', () => {
  it('inspect validates against image dims with named defects', () => {
    const ok = inspectSpriteSheet({ width: 128, height: 64 }, SHEET);
    expect(ok.ok).toBe(true);
    expect(ok.frameCount).toBe(8);
    const bad = inspectSpriteSheet({ width: 96, height: 64 }, SHEET);
    expect(bad.ok).toBe(false);
    expect(bad.errors.join(' ')).toMatch(/exceeds image width/);
    const badFrame = inspectSpriteSheet({ width: 128, height: 64 }, {
      ...SHEET, animations: [{ name: 'x', frames: [9], fps: 4 }],
    });
    expect(badFrame.errors.join(' ')).toMatch(/frame 9 is outside the sheet/);
  });

  it('sampleAnimFrame loops and clamps deterministically', () => {
    const run = SHEET.animations[1]!;
    expect(sampleAnimFrame(run, 0).frame).toBe(2);
    expect(sampleAnimFrame(run, 0.125).frame).toBe(3);
    expect(sampleAnimFrame(run, 0.5).frame).toBe(2); // wrapped
    const jump = SHEET.animations[2]!;
    expect(sampleAnimFrame(jump, 10).finished).toBe(true);
    expect(sampleAnimFrame(jump, 10).frame).toBe(6);
  });

  it('FrameAnimator reuses G3 state machine semantics', () => {
    const fa = new FrameAnimator(SHEET, SM);
    let r = fa.update(1 / 60);
    expect(r.state).toBe('idle');
    expect([0, 1]).toContain(r.frame);
    fa.setParam('speed', 5);
    r = fa.update(1 / 60);
    expect(r.state).toBe('run');
    expect([2, 3, 4, 5]).toContain(r.frame);
    fa.setTrigger('jump');
    fa.setParam('grounded', false);
    r = fa.update(1 / 60);
    expect(r.state).toBe('jump');
    expect(r.frame).toBe(6);
    // exitTime 0.5 of jump clip (0.125s) -> after ~4 frames falls.
    for (let i = 0; i < 10; i++) r = fa.update(1 / 60);
    expect(r.state).toBe('fall');
    expect(r.frame).toBe(7);
    fa.setParam('grounded', true);
    r = fa.update(1 / 60);
    expect(r.state).toBe('idle');
    expect(fa.history()).toEqual(['idle', 'run', 'jump', 'fall', 'idle']);
  });

  it('FrameAnimator rejects unknown clips via G3 validation', () => {
    const bad: AnimStateMachineDef = {
      ...SM,
      states: [...SM.states, { name: 'swim', clip: 'swim' }],
    };
    expect(() => new FrameAnimator(SHEET, bad)).toThrow(/swim/);
  });

  it('direct mode plays one animation', () => {
    const fa = new FrameAnimator(SHEET, null, 'run');
    const frames = new Set<number>();
    for (let i = 0; i < 60; i++) frames.add(fa.update(1 / 60).frame);
    expect([...frames].sort()).toEqual([2, 3, 4, 5]);
  });
});

describe('tilemap + swept collision', () => {
  const map = new TilemapRuntime(makeMap([
    '          ',
    '          ',
    '   W      ',
    '   W      ',
    '##########',
  ]), TILESET);

  it('solid queries honor tileset solid flags and bounds', () => {
    expect(map.isSolid(0, 0)).toBe(true);
    expect(map.isSolid(3, 1)).toBe(true); // W column bottom cell (ty=1)
    expect(map.isSolid(3, 2)).toBe(true);
    expect(map.isSolid(0, 1)).toBe(false);
    expect(map.isSolid(-1, 0)).toBe(false);
    expect(map.isSolid(99, 99)).toBe(false);
    const decor = new TilemapRuntime(makeMap(['...', '###']), TILESET);
    expect(decor.isSolid(1, 1)).toBe(false); // decor non-solid
    expect(decor.isSolid(1, 0)).toBe(true);
  });

  it('falls onto floor exactly (resting contact, no penetration)', () => {
    const box = { cx: 1.5, cy: 4, hx: 0.35, hy: 0.5 };
    const r = moveAabb(box, 0, -10, map);
    expect(r.hitDown).toBe(true);
    expect(r.y).toBeCloseTo(1.5, 12); // floor top y=1 + hy 0.5
    expect(r.groundTile).toBe(true);
  });

  it('no tunneling at extreme speed (1000 u/s into a 1-tile wall)', () => {
    const box = { cx: 1.5, cy: 1.5, hx: 0.35, hy: 0.5 };
    const r = moveAabb(box, 1000, 0, map);
    expect(r.hitRight).toBe(true);
    expect(r.x).toBeCloseTo(3 - 0.35, 12); // wall face at x=3
    const r2 = moveAabb({ cx: 5.5, cy: 1.5, hx: 0.35, hy: 0.5 }, -1000, 0, map);
    expect(r2.hitLeft).toBe(true);
    expect(r2.x).toBeCloseTo(4 + 0.35, 12);
    const r3 = moveAabb({ cx: 1.5, cy: 4.5, hx: 0.35, hy: 0.5 }, 0, -1000, map);
    expect(r3.y).toBeCloseTo(1.5, 12);
  });

  it('recovers a corner-penetrating mover instead of sticking inside a tile (G1 regression)', () => {
    // 2x2 stone block at tiles (3..4, 1..2); mover starts embedded
    // in tile (3,1) like the G1 village-well trap: sweeps alone
    // ignore already-overlapped tiles and the mover sticks forever.
    const block = new TilemapRuntime(makeMap([
      '          ',
      '   ##     ',
      '   ##     ',
      '##########',
    ]), TILESET);
    const stuck = { cx: 3.65, cy: 1.5, hx: 0.35, hy: 0.4 };
    // Push east: depenetration must free the mover (west face or
    // south face), and continued movement must make progress.
    let pos = { ...stuck };
    for (let i = 0; i < 60; i++) {
      const r = moveAabb(pos, 0.07, 0, block);
      pos = { cx: r.x, cy: r.y, hx: 0.35, hy: 0.4 };
    }
    const overlapsTile = (cx: number, cy: number) => {
      const minX = cx - 0.35; const maxX = cx + 0.35;
      const minY = cy - 0.4; const maxY = cy + 0.4;
      for (let ty = 0; ty < 4; ty++) for (let tx = 0; tx < 10; tx++) {
        if (!block.isSolid(tx, ty)) continue;
        if (minX < tx + 1 && maxX > tx && minY < ty + 1 && maxY > ty) return true;
      }
      return false;
    };
    expect(overlapsTile(pos.cx, pos.cy)).toBe(false);
    // And the mover can now travel around the block: slide north
    // over the block (it sits on the floor, so south is sealed)
    // then east must clear the block's east face.
    for (let i = 0; i < 40; i++) {
      const r = moveAabb(pos, 0, 0.07, block);
      pos = { cx: r.x, cy: r.y, hx: 0.35, hy: 0.4 };
    }
    for (let i = 0; i < 120; i++) {
      const r = moveAabb(pos, 0.07, 0, block);
      pos = { cx: r.x, cy: r.y, hx: 0.35, hy: 0.4 };
    }
    expect(pos.cx).toBeGreaterThan(5.35);
    expect(overlapsTile(pos.cx, pos.cy)).toBe(false);
  });

  it('resting mover with float-dust bottom edge crosses tile boundaries freely', () => {
    // Regression: cy-hy = 1.4-0.4 = 0.9999999999999999 in float64.
    // The floor row must not act as a wall at every tile boundary.
    const wide = new TilemapRuntime(makeMap([' '.repeat(30), '#'.repeat(30)]), TILESET);
    let x = 5.5;
    const y = 1.4;
    for (let i = 0; i < 300; i++) {
      const r = moveAabb({ cx: x, cy: y, hx: 0.35, hy: 0.4 }, 0.02, -0.01, wide);
      expect(r.hitRight).toBe(false);
      expect(r.hitDown).toBe(true);
      x = r.x;
    }
    expect(x).toBeCloseTo(5.5 + 300 * 0.02, 9);
    // Same leftwards.
    for (let i = 0; i < 300; i++) {
      const r = moveAabb({ cx: x, cy: y, hx: 0.35, hy: 0.4 }, -0.02, -0.01, wide);
      expect(r.hitLeft).toBe(false);
      x = r.x;
    }
    expect(x).toBeCloseTo(5.5, 9);
  });

  it('ceiling hit and corner sliding', () => {
    const ceil = new TilemapRuntime(makeMap([
      '#####',
      '     ',
      '     ',
      '#####',
    ]), TILESET);
    const r = moveAabb({ cx: 2.5, cy: 1.5, hx: 0.35, hy: 0.5 }, 0, 10, ceil);
    expect(r.hitUp).toBe(true);
    expect(r.y).toBeCloseTo(3 - 0.5, 12);
    // Slide along floor: horizontal move while pressed down stays grounded.
    const r2 = moveAabb({ cx: 1.5, cy: 1.5, hx: 0.35, hy: 0.5 }, 1, -0.1, map);
    expect(r2.x).toBeCloseTo(2.5, 12);
    expect(r2.hitDown).toBe(true);
    expect(r2.y).toBeCloseTo(1.5, 12);
  });

  it('dynamic solids: land on platform, depenetration pushes up', () => {
    const platform = { minX: 2, minY: 2, maxX: 4, maxY: 2.3, id: 'p1' };
    const r = moveAabb({ cx: 3, cy: 4, hx: 0.35, hy: 0.5 }, 0, -5, null, [platform]);
    expect(r.hitDown).toBe(true);
    expect(r.y).toBeCloseTo(2.8, 12);
    expect(r.groundBox?.id).toBe('p1');
    const sunk = moveAabb({ cx: 3, cy: 2.6, hx: 0.35, hy: 0.5 }, 0, 0, null, [platform]);
    expect(sunk.y).toBeCloseTo(2.8, 12);
  });

  it('circle collision: rest on floor, no tunneling', () => {
    const r = moveCircle({ cx: 1.5, cy: 4, r: 0.4 }, 0, -100, map);
    expect(r.hitDown).toBe(true);
    expect(r.y).toBeCloseTo(1.4, 6);
    const r2 = moveCircle({ cx: 1.5, cy: 1.4, r: 0.4 }, 100, 0, map);
    expect(r2.x).toBeLessThanOrEqual(3 - 0.4 + 1e-6);
    expect(r2.x).toBeGreaterThan(2.5);
    expect(circleOverlapsAabb({ cx: 0, cy: 0, r: 1 }, { cx: 1.5, cy: 0, hx: 1, hy: 1 })).toBe(true);
    expect(circlesOverlap({ cx: 0, cy: 0, r: 1 }, { cx: 3, cy: 0, r: 1 })).toBe(false);
  });
});

describe('character controller', () => {
  const flat = new TilemapRuntime(makeMap([
    '                    ',
    '                    ',
    '                    ',
    '                    ',
    '####################',
  ]), TILESET);
  const dt = 1 / 60;

  it('gravity lands, run moves, jump arcs and lands', () => {
    const c = new CharacterController({}, { x: 0.35, y: 0.5 }, { x: 2, y: 3 });
    for (let i = 0; i < 120; i++) c.step(dt, { moveX: 0, jumpHeld: false, jumpPressed: false }, flat);
    expect(c.state.grounded).toBe(true);
    expect(c.state.y).toBeCloseTo(1.5, 9);
    const x0 = c.state.x;
    for (let i = 0; i < 60; i++) c.step(dt, { moveX: 1, jumpHeld: false, jumpPressed: false }, flat);
    expect(c.state.x - x0).toBeCloseTo(6, 6); // 6 u/s * 1s
    expect(c.state.grounded).toBe(true);
    c.step(dt, { moveX: 0, jumpHeld: true, jumpPressed: true }, flat);
    expect(c.state.justJumped).toBe(true);
    let peak = 0;
    for (let i = 0; i < 120; i++) {
      c.step(dt, { moveX: 0, jumpHeld: true, jumpPressed: false }, flat);
      peak = Math.max(peak, c.state.y);
    }
    // v^2/2g = 13^2/60 ≈ 2.82 above rest 1.5.
    expect(peak).toBeGreaterThan(4.1);
    expect(peak).toBeLessThan(4.5);
    expect(c.state.grounded).toBe(true);
    expect(c.state.y).toBeCloseTo(1.5, 9);
  });

  it('variable jump: early release lowers the arc', () => {
    const run = (holdFrames: number): number => {
      const c = new CharacterController({}, { x: 0.35, y: 0.5 }, { x: 2, y: 1.5 });
      c.step(dt, { moveX: 0, jumpHeld: true, jumpPressed: true }, flat);
      let peak = 0;
      for (let i = 0; i < 120; i++) {
        c.step(dt, { moveX: 0, jumpHeld: i < holdFrames, jumpPressed: false }, flat);
        peak = Math.max(peak, c.state.y);
      }
      return peak;
    };
    expect(run(2)).toBeLessThan(run(60));
  });

  it('coyote time + jump buffer', () => {
    const ledge = new TilemapRuntime(makeMap([
      '          ',
      '          ',
      '          ',
      '          ',
      '#####     ',
    ]), TILESET);
    const c = new CharacterController({}, { x: 0.35, y: 0.5 }, { x: 4.5, y: 1.5 });
    c.step(dt, { moveX: 0, jumpHeld: false, jumpPressed: false }, ledge); // settle: grounded
    expect(c.state.grounded).toBe(true);
    // Run right off the ledge (edge at x=5) until airborne.
    for (let i = 0; i < 30 && c.state.grounded; i++) c.step(dt, { moveX: 1, jumpHeld: false, jumpPressed: false }, ledge);
    expect(c.state.grounded).toBe(false);
    // Press jump within coyote window (0.1s): still jumps.
    c.step(dt, { moveX: 1, jumpHeld: true, jumpPressed: true }, ledge);
    expect(c.state.justJumped).toBe(true);

    // Buffer: press slightly before landing (fall from 0.1 above rest
    // takes ~5 frames < 0.12s buffer window).
    const c2 = new CharacterController({}, { x: 0.35, y: 0.5 }, { x: 2, y: 1.6 });
    c2.step(dt, { moveX: 0, jumpHeld: true, jumpPressed: true }, flat); // airborne, buffered
    let jumped = false;
    for (let i = 0; i < 30; i++) {
      c2.step(dt, { moveX: 0, jumpHeld: true, jumpPressed: false }, flat);
      if (c2.state.justJumped) jumped = true;
    }
    expect(jumped).toBe(true);
  });

  it('wall stops horizontal movement exactly at the face', () => {
    const walled = new TilemapRuntime(makeMap([
      '          ',
      '          ',
      '     W    ',
      '     W    ',
      '##########',
    ]), TILESET);
    const c = new CharacterController({}, { x: 0.35, y: 0.5 }, { x: 2, y: 1.5 });
    for (let i = 0; i < 120; i++) c.step(dt, { moveX: 1, jumpHeld: false, jumpPressed: false }, walled);
    expect(c.state.x).toBeCloseTo(5 - 0.35, 9);
    expect(c.state.grounded).toBe(true);
  });

  it('determinism: same script twice => identical trajectory', () => {
    const run = (): string => {
      const c = new CharacterController({}, { x: 0.35, y: 0.5 }, { x: 2, y: 1.5 });
      const pts: string[] = [];
      for (let i = 0; i < 300; i++) {
        c.step(dt, { moveX: i < 100 ? 1 : i < 150 ? -1 : 0, jumpHeld: i >= 50 && i < 80, jumpPressed: i === 50 }, flat);
        pts.push(`${c.state.x.toFixed(6)},${c.state.y.toFixed(6)}`);
      }
      return pts.join(';');
    };
    expect(run()).toBe(run());
  });
});

describe('moving platform', () => {
  it('ping-pongs and carries the character', () => {
    const p = new MovingPlatform('p1', { x: 2, y: 0.3 }, [{ x: 2, y: 2 }, { x: 6, y: 2 }], 2);
    const dt = 1 / 60;
    for (let i = 0; i < 60; i++) p.step(dt);
    expect(p.center.x).toBeCloseTo(4, 6);
    for (let i = 0; i < 60; i++) p.step(dt);
    expect(p.center.x).toBeCloseTo(6, 6);
    for (let i = 0; i < 60; i++) p.step(dt);
    expect(p.center.x).toBeCloseTo(4, 6); // returning

    const p2 = new MovingPlatform('p2', { x: 2, y: 0.3 }, [{ x: 2, y: 2 }, { x: 8, y: 2 }], 2);
    const c = new CharacterController({}, { x: 0.35, y: 0.5 }, { x: 2, y: 2.65 });
    let offsetAt10 = 0;
    for (let i = 0; i < 180; i++) {
      const box = p2.step(dt);
      c.step(dt, { moveX: 0, jumpHeld: false, jumpPressed: false }, null, [box]);
      if (i === 10) offsetAt10 = c.state.x - p2.center.x;
    }
    expect(c.state.grounded).toBe(true);
    // Carried: relative offset to the platform stays constant.
    expect(c.state.x - p2.center.x).toBeCloseTo(offsetAt10, 6);
    expect(Math.abs(offsetAt10)).toBeLessThan(0.05);
    expect(c.state.y).toBeCloseTo(2.65, 6);
  });
});

describe('input latch residue', () => {
  it('reset clears held+pressed; held key stays inert until re-press', () => {
    const latch = new InputLatch();
    latch.keyDown('moveRight');
    latch.keyDown('jump');
    expect(latch.isHeld('moveRight')).toBe(true);
    expect(latch.wasPressed('jump')).toBe(true);
    latch.endFrame();
    expect(latch.wasPressed('jump')).toBe(false);
    expect(latch.isHeld('jump')).toBe(true);

    latch.reset(); // pause / restart / scene switch
    expect(latch.clean).toBe(true);
    expect(latch.isHeld('moveRight')).toBe(false);
    // Physical key still down: repeat keyDown must not resurrect it.
    latch.keyDown('moveRight');
    expect(latch.isHeld('moveRight')).toBe(false);
    expect(latch.wasPressed('moveRight')).toBe(false);
    // Release + fresh press works again.
    latch.keyUp('moveRight');
    latch.keyDown('moveRight');
    expect(latch.isHeld('moveRight')).toBe(true);
    expect(latch.wasPressed('moveRight')).toBe(true);
  });
});
