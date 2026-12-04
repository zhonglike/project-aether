// M9 transform-math unit checks (bridge#7 unit 2/5 gates): compose/decompose
// round-trip, non-uniform scale under rotated parent (shear boundary policy),
// snap boundaries, multi-select relative transform preservation.
// Run: npx tsx tests/unit-transform-math.mts
import {
  compose, decompose, invert, multiply, applyToPoint, snapValue,
  shearAmount, hasShear, SHEAR_EPSILON, type TRS,
} from '../apps/editor/src/transformMath.js';

let failures = 0;
function check(name: string, cond: boolean, detail = ''): void {
  if (cond) console.log(`  ok: ${name}`);
  else { failures++; console.error(`  FAIL: ${name} ${detail}`); }
}
const near = (a: number, b: number, eps = 1e-6) => Math.abs(a - b) <= eps;
const vecNear = (a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }, eps = 1e-5) =>
  near(a.x, b.x, eps) && near(a.y, b.y, eps) && near(a.z, b.z, eps);

// Round-trip: pure TRS decomposes losslessly.
const trs: TRS = { position: { x: 3, y: -2, z: 5 }, rotation: { x: 10, y: 40, z: -25 }, scale: { x: 2, y: 0.5, z: 1.5 } };
const back = decompose(compose(trs));
check('compose/decompose round-trip position', vecNear(back.position, trs.position));
check('compose/decompose round-trip scale', vecNear(back.scale, trs.scale, 1e-4));
check('pure TRS has no shear', !hasShear(compose(trs)), `shear=${shearAmount(compose(trs))}`);

// Non-uniform scale under rotated parent -> child world matrix has shear;
// decompose drops it (policy: position exact, rotation/scale approximated,
// editor warns via hasShear). Verify detection + position exactness.
const parent: TRS = { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 45, z: 0 }, scale: { x: 3, y: 1, z: 1 } };
const child: TRS = { position: { x: 2, y: 1, z: 0 }, rotation: { x: 0, y: 30, z: 0 }, scale: { x: 1, y: 1, z: 1 } };
const world = multiply(compose(parent), compose(child));
check('rotated parent + non-uniform scale produces detectable shear', hasShear(world), `shear=${shearAmount(world)} eps=${SHEAR_EPSILON}`);
const dec = decompose(world);
const worldPos = applyToPoint(world, { x: 0, y: 0, z: 0 });
check('shear decompose keeps position exact', vecNear(dec.position, worldPos, 1e-5));
// Recomposed matrix differs from original only by the dropped shear:
const recomposed = compose(dec);
check('shear decompose position still maps origin identically', vecNear(applyToPoint(recomposed, { x: 0, y: 0, z: 0 }), worldPos, 1e-5));
// Uniform-scale parent: no shear.
const parentU: TRS = { ...parent, scale: { x: 2, y: 2, z: 2 } };
check('uniform-scale rotated parent has no shear', !hasShear(multiply(compose(parentU), compose(child))));

// Multi-select relative transform: applying one world delta to two entities
// preserves their relative offset exactly.
const a: TRS = { position: { x: 1, y: 0, z: 2 }, rotation: { x: 0, y: 20, z: 0 }, scale: { x: 1, y: 1, z: 1 } };
const b: TRS = { position: { x: 4, y: 1, z: -3 }, rotation: { x: 0, y: -50, z: 0 }, scale: { x: 1, y: 2, z: 1 } };
const delta = compose({ position: { x: 5, y: 2, z: -1 }, rotation: { x: 0, y: 90, z: 0 }, scale: { x: 1, y: 1, z: 1 } });
const a2 = decompose(multiply(delta, compose(a)));
const b2 = decompose(multiply(delta, compose(b)));
const offBefore = Math.hypot(b.position.x - a.position.x, b.position.y - a.position.y, b.position.z - a.position.z);
const offAfter = Math.hypot(b2.position.x - a2.position.x, b2.position.y - a2.position.y, b2.position.z - a2.position.z);
check('rigid delta preserves multi-select relative distance', near(offBefore, offAfter, 1e-4), `${offBefore} vs ${offAfter}`);
// Inverse delta restores originals (cancel/undo math).
const inv = invert(delta);
const aBack = decompose(multiply(inv, compose(a2)));
check('inverse delta restores original position', vecNear(aBack.position, a.position, 1e-4));

// Snap boundaries.
check('snap rounds to grid', snapValue(1.3, 0.5) === 1.5 && snapValue(1.24, 0.5) === 1);
check('snap negative values', snapValue(-1.3, 0.5) === -1.5);
check('snap exact multiple unchanged', snapValue(2.5, 0.5) === 2.5);
check('snap step 0 disables snapping', snapValue(1.37, 0) === 1.37);
check('snap negative step disables snapping', snapValue(1.37, -1) === 1.37);
check('snap angle step', snapValue(47, 15) === 45);

if (failures > 0) { console.error(`TRANSFORM MATH FAIL (${failures})`); process.exit(1); }
console.log('TRANSFORM MATH PASS');
