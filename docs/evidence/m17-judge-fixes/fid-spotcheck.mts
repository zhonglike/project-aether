// FID-01/02 spot-check against the Ember Vale exam scene (judge findings).
// Run: ./node_modules/.bin/tsx docs/evidence/m17-judge-fixes/fid-spotcheck.mts
// Requires the exam build at /tmp/aether-exam-work (build-exam.mts output).
import { readFileSync, writeFileSync } from 'node:fs';
import { diagnoseQa, type SceneData } from '../../../packages/engine-core/src/index.js';
import { GameRuntime, MemorySaveStorage, FIXED_DT } from '../../../packages/runtime/src/index.js';
import { walkTo, settle } from '../../ai-authoring/examples/exam-adventure/exam-lib.mts';

const scene = JSON.parse(readFileSync('/tmp/aether-exam-work/exam-scene.json', 'utf8')) as SceneData;
const out: Record<string, unknown> = {};
let failures = 0;
const check = (name: string, ok: boolean, extra = '') => { console.log(`${ok ? 'ok' : 'FAIL'}: ${name} ${extra}`); if (!ok) failures++; };

// 1) Authored gate placement (bridge exit, x=31): detector reports
// reachable. Physical proof below shows this is accurate: the gate
// does not seal the crossing (flat bank beside its north end).
const qa = diagnoseQa(scene, 1, { assetIndex: [] });
out.authoredGateNavFindings = qa.issues.filter((i) => i.type === 'NAV_UNREACHABLE').map((i) => i.objectId);

// 2) Same gate moved onto the deck mid-span (over the river): the
// FID-01 fix must flag NAV_UNREACHABLE.
const moved = structuredClone(scene);
const gate = Object.values(moved.entities).find((e) => e.id.includes('gate-bridge'))!;
(gate.components['Transform'] as { position: { x: number; y: number; z: number } }).position = { x: 20, y: 5.53, z: -0.5 };
const qa2 = diagnoseQa(moved, 1, { assetIndex: [] });
out.onDeckGateNavFindings = qa2.issues.filter((i) => i.type === 'NAV_UNREACHABLE').map((i) => i.objectId);
// Ember Vale's river is shallow and wadeable in the runtime (proven in
// step 3b), so even an on-deck gate does not isolate the far bank in
// this scene: detector 'reachable' must AGREE with runtime physics.
// The isolated-crossing detection proof lives in unit tests FID-01a-e
// (deep channel + WaterBody, bridge the only crossing).

// 3) Physical detour proof for the authored placement.
const rt = new GameRuntime();
await rt.load(structuredClone(scene));
settle(rt);
rt.player!.teleport({ x: 24, y: rt.player!.position.y, z: -1 }, 0);
settle(rt);
const detour = walkTo(rt, 28, 3, 60 * 20) && walkTo(rt, 34, 3, 60 * 20);
out.authoredGateDetourWalkable = detour && rt.player!.position.x > 32;
check('authored gate detour physically walkable (detector reachable verdict accurate)', out.authoredGateDetourWalkable as boolean);

// 3b) River wade proof: crossing away from the bridge is walkable in
// the runtime, so the on-deck-gate detector verdict (reachable) also
// agrees with physics. Ember Vale gating is scripted-path soft, not
// physically sealed — recorded in KNOWN_ISSUES.
rt.player!.teleport({ x: 8, y: rt.player!.position.y, z: 8 }, 0);
settle(rt);
out.riverWadeWalkable = walkTo(rt, 34, 8, 60 * 30) && rt.player!.position.x > 32;
check('river wade physically walkable (on-deck gate verdict agreement)', out.riverWadeWalkable as boolean);
check('detector/runtime agreement on authored gate', (out.authoredGateNavFindings as string[]).length === 0 && (out.authoredGateDetourWalkable as boolean));
check('detector/runtime agreement on on-deck gate', (out.onDeckGateNavFindings as string[]).length === 0 && (out.riverWadeWalkable as boolean));

// 4) FID-02 objective persistence on the real runtime.
rt.objective = 'Gather 3 vale crystals';
const storage = new MemorySaveStorage();
rt.save(storage);
const rt2 = new GameRuntime();
await rt2.load(structuredClone(scene));
settle(rt2);
rt2.loadSave(storage);
out.objectiveAfterLoad = rt2.objective;
check('FID-02 objective preserved after load', rt2.objective === 'Gather 3 vale crystals');
rt.dispose(); rt2.dispose();

out.pass = failures === 0;
writeFileSync(new URL('./fid-spotcheck.json', import.meta.url), JSON.stringify(out, null, 2));
console.log(failures === 0 ? 'PASS fid-spotcheck' : `FAIL fid-spotcheck (${failures})`);
process.exit(failures === 0 ? 0 : 1);
