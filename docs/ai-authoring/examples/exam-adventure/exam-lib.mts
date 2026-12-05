// Shared helpers for the Ember Vale exam game (guide dogfood).
// Everything here follows docs/AI_GAME_AUTHORING_GUIDE.md paths only:
// M0 commands, diagnose -> plan -> authorized transaction -> re-diagnose,
// GameRuntime playthrough assertions, buildProject export.
import * as fs from 'node:fs';
import * as path from 'node:path';
import {
  diagnoseQa, diagnoseScene, judgeLicense, planBatchFix, qaReportAsDiagnosticReport,
  type CommandExecutor, type SceneData, type TransactionEnvelope,
} from '../../../../packages/engine-core/src/index.js';
import type { LibraryStore } from '../../../../packages/asset-library/src/index.js';
import { demoBlueprint, type WorldBlueprint } from '../../../../packages/world-builder/src/index.js';
import { FIXED_DT, GameRuntime, type InputFrame } from '../../../../packages/runtime/src/index.js';
import type { GraphDocument } from '../../../../packages/scripting/src/index.js';

export const WORK = '/tmp/aether-exam-work';
export const EVIDENCE = 'docs/evidence/agent-guide';
export const SCENE_ID = 'exam-vale';

export function writeEvidence(name: string, data: unknown): void {
  fs.mkdirSync(EVIDENCE, { recursive: true });
  fs.writeFileSync(path.join(EVIDENCE, name), `${JSON.stringify(data, null, 2)}\n`);
}

export class Checks {
  results: { name: string; pass: boolean; detail: string }[] = [];
  check(name: string, cond: boolean, detail = ''): void {
    this.results.push({ name, pass: cond, detail });
    console.log(`  ${cond ? 'ok' : 'FAIL'}: ${name}${detail ? ` (${detail})` : ''}`);
    if (!cond) throw new Error(`CHECK FAILED: ${name} ${detail}`);
  }
  get passed(): number { return this.results.filter((r) => r.pass).length; }
}

// ---- blueprint ---------------------------------------------------------------

export function examBlueprint(): WorldBlueprint {
  const bp = demoBlueprint();
  bp.blueprintId = 'ember-vale';
  bp.name = 'Ember Vale';
  for (const poi of bp.pois) {
    if (poi.id === 'elder') poi.name = 'Elder Mira';
    if (poi.id === 'signpost-bridge') poi.name = 'East forest — beware the warden';
  }
  // No leverPoiId/gatePoiId: the exam graph owns gating (blessing check).
  bp.gameplay = {
    questId: 'crystal-quest', title: 'Gather the vale crystals',
    collectItem: 'crystal', collectCount: 3, rewardItem: 'medal',
  };
  return bp;
}

export function findBySuffix(scene: SceneData, suffix: string): string {
  const id = Object.keys(scene.entities).find((k) => k.endsWith(suffix));
  if (!id) throw new Error(`entity with suffix ${suffix} not found`);
  return id;
}
export function entityPos(scene: SceneData, id: string): { x: number; y: number; z: number } {
  return scene.entities[id]!.components['Transform']!['position'] as { x: number; y: number; z: number };
}

// ---- exam graph ---------------------------------------------------------------

class GraphBuilder {
  nodes: Record<string, unknown>[] = [];
  edges: Record<string, unknown>[] = [];
  private seq = 0;
  node(type: string, params: Record<string, unknown> = {}): string {
    const id = `n${++this.seq}`;
    this.nodes.push({ id, type, params, x: 40 + this.seq * 160, y: 80 });
    return id;
  }
  edge(from: string, fromPort: string, to: string, toPort: string): void {
    this.edges.push({ id: `e${this.edges.length + 1}`, from: { node: from, port: fromPort }, to: { node: to, port: toPort } });
  }
  /** Effect chain: wire exec out->in sequentially; returns first node id. */
  chain(ids: string[]): void {
    for (let i = 0; i + 1 < ids.length; i++) this.edge(ids[i]!, 'out', ids[i + 1]!, 'in');
  }
  setObjective(text: string): string {
    const c = this.node('math.constString', { value: text });
    const o = this.node('ui.setObjective');
    this.edge(c, 'value', o, 'text');
    return o;
  }
  setFlag(flag: string, value: boolean): string {
    const c = this.node('math.constBool', { value });
    const s = this.node('game.setFlag', { flag });
    this.edge(c, 'value', s, 'value');
    return s;
  }
  showMessage(text: string): string { return this.node('ui.showMessage', { text }); }
  playSfx(name: string): string { return this.node('audio.playSfx', { name }); }
  getFlag(flag: string): string { return this.node('game.getFlag', { flag }); }
  not(a: string, port = 'value'): string {
    const n = this.node('logic.not');
    this.edge(a, port, n, 'a');
    return n;
  }
  and(a: string, aPort: string, b: string, bPort: string): string {
    const n = this.node('logic.and');
    this.edge(a, aPort, n, 'a');
    this.edge(b, bPort, n, 'b');
    return n;
  }
  compare(a: string, aPort: string, op: string, bValue: number): string {
    const c = this.node('math.constNumber', { value: bValue });
    const n = this.node('math.compare', { op });
    this.edge(a, aPort, n, 'a');
    this.edge(c, 'value', n, 'b');
    return n;
  }
}

export interface ExamIds {
  elder: string; lever: string; gate: string; signpost: string;
  beacon: string; warden: string;
  gatePos: { x: number; y: number; z: number };
}

export const OBJECTIVES = {
  talk: 'Talk to Elder Mira in the village',
  lever: 'Pull the bridge lever',
  collect: 'Gather 3 vale crystals',
  beacon: 'Reach the beacon',
  win: 'You win — Ember Vale is lit again',
  lose: 'Caught by the Vale Warden — game over',
};

export function buildExamGraph(ids: ExamIds): GraphDocument {
  const g = new GraphBuilder();

  // onStart: welcome + first objective.
  const onStart = g.node('event.onStart');
  const startChain = [g.setObjective(OBJECTIVES.talk), g.showMessage('Welcome to Ember Vale. Elder Mira waits in the village.')];
  g.edge(onStart, 'out', startChain[0]!, 'in');
  g.chain(startChain);

  // Talk to Elder Mira: blessing + lever objective.
  const onTalk = g.node('event.onNpcTalk', { entityId: ids.elder });
  const talkChain = [
    g.setFlag('elderBlessing', true),
    g.setObjective(OBJECTIVES.lever),
    g.showMessage("Elder Mira: The vale crystals sleep beyond the bridge. My blessing opens the way."),
    g.playSfx('talk'),
  ];
  g.edge(onTalk, 'out', talkChain[0]!, 'in');
  g.chain(talkChain);

  // Lever: blessing-gated gate opening.
  const onLever = g.node('event.onInteract', { entityId: ids.lever });
  const blessing = g.getFlag('elderBlessing');
  const leverBranch = g.node('flow.branch');
  g.edge(onLever, 'out', leverBranch, 'in');
  g.edge(blessing, 'value', leverBranch, 'condition');
  const gx = g.node('math.constNumber', { value: ids.gatePos.x });
  const gy = g.node('math.constNumber', { value: ids.gatePos.y + 3.4 });
  const gz = g.node('math.constNumber', { value: ids.gatePos.z });
  const upPos = g.node('math.vec3');
  g.edge(gx, 'value', upPos, 'x');
  g.edge(gy, 'value', upPos, 'y');
  g.edge(gz, 'value', upPos, 'z');
  const openGate = g.node('scene.setTransform', { entityId: ids.gate });
  g.edge(upPos, 'value', openGate, 'position');
  const beaconAnim = g.node('anim.play', { entityId: ids.beacon, clip: 'pulse' });
  const openChain = [
    openGate,
    g.setFlag('gateOpen', true),
    g.setObjective(OBJECTIVES.collect),
    g.showMessage('The gate rises.'),
    g.playSfx('trigger'),
    beaconAnim,
  ];
  g.edge(leverBranch, 'true', openChain[0]!, 'in');
  g.chain(openChain);
  const deniedChain = [
    g.showMessage("The lever resists. Elder Mira's blessing is required."),
    g.playSfx('interact'),
  ];
  g.edge(leverBranch, 'false', deniedChain[0]!, 'in');
  g.chain(deniedChain);

  // Signpost: directions + warden warning.
  const onSign = g.node('event.onInteract', { entityId: ids.signpost });
  const signChain = [
    g.showMessage('East forest: crystals beyond the bridge. Beware the Vale Warden — keep your distance.'),
    g.playSfx('interact'),
  ];
  g.edge(onSign, 'out', signChain[0]!, 'in');
  g.chain(signChain);

  // Pickup: objective tracks collection progress. Guarded by gameWon:
  // the win tick and the pickup event can land in the same flush (the
  // player may pass the beacon before finishing collection), and an
  // unguarded pickup branch would overwrite the win objective.
  const onPickup = g.node('event.onPickup', { itemId: 'crystal' });
  const wonGuard = g.node('flow.branch');
  g.edge(onPickup, 'out', wonGuard, 'in');
  g.edge(g.getFlag('gameWon'), 'value', wonGuard, 'condition');
  g.edge(wonGuard, 'true', g.setObjective(OBJECTIVES.win), 'in');
  const count = g.node('game.getItemCount', { itemId: 'crystal' });
  const haveThree = g.compare(count, 'count', '>=', 3);
  const pickupBranch = g.node('flow.branch');
  g.edge(wonGuard, 'false', pickupBranch, 'in');
  g.edge(haveThree, 'result', pickupBranch, 'condition');
  g.edge(pickupBranch, 'true', g.setObjective(OBJECTIVES.beacon), 'in');
  g.edge(pickupBranch, 'false', g.setObjective(OBJECTIVES.collect), 'in');

  // Win/lose evaluated every tick (quest order does not matter).
  const onTick = g.node('event.onTick');
  const count2 = g.node('game.getItemCount', { itemId: 'crystal' });
  const crystalsDone = g.compare(count2, 'count', '>=', 3);
  const beaconStatus = g.node('game.getQuestStatus', { questId: 'beacon-reach' });
  const beaconDone = g.compare(beaconStatus, 'progress', '>=', 1);
  const notWon = g.not(g.getFlag('gameWon'));
  const notLost = g.not(g.getFlag('gameLost'));
  const winCond = g.and(g.and(crystalsDone, 'result', beaconDone, 'result'), 'result', g.and(notWon, 'result', notLost, 'result'), 'result');
  const winBranch = g.node('flow.branch');
  g.edge(onTick, 'out', winBranch, 'in');
  g.edge(winCond, 'result', winBranch, 'condition');
  const winChain = [
    g.setFlag('gameWon', true),
    g.setObjective(OBJECTIVES.win),
    g.showMessage('The beacon blazes. Ember Vale is safe.'),
    g.playSfx('questComplete'),
  ];
  g.edge(winBranch, 'true', winChain[0]!, 'in');
  g.chain(winChain);

  const playerPos = g.node('scene.getPosition', { entityId: '__player' });
  const wardenPos = g.node('scene.getPosition', { entityId: ids.warden });
  const dist = g.node('math.distance');
  g.edge(playerPos, 'position', dist, 'a');
  g.edge(wardenPos, 'position', dist, 'b');
  const caught = g.compare(dist, 'value', '<=', 2.0);
  const notWon2 = g.not(g.getFlag('gameWon'));
  const notLost2 = g.not(g.getFlag('gameLost'));
  const loseCond = g.and(caught, 'result', g.and(notWon2, 'result', notLost2, 'result'), 'result');
  const loseBranch = g.node('flow.branch');
  g.edge(winBranch, 'false', loseBranch, 'in');
  g.edge(loseCond, 'result', loseBranch, 'condition');
  const loseChain = [
    g.setFlag('gameLost', true),
    g.setObjective(OBJECTIVES.lose),
    g.showMessage("The Warden's grip is iron. The vale dims."),
    g.playSfx('trigger'),
  ];
  g.edge(loseBranch, 'true', loseChain[0]!, 'in');
  g.chain(loseChain);

  return {
    format: 'aether-graph', formatVersion: 1, graphId: 'exam-gameplay',
    name: 'Ember Vale gameplay', version: 1,
    permissions: ['scene.transform', 'game.flags', 'ui.message', 'audio.play', 'anim.control'],
    variables: [], nodes: g.nodes, edges: g.edges, groups: [],
  } as unknown as GraphDocument;
}

// ---- diagnostics / repair loop ------------------------------------------------

export function assetIndexOf(library: LibraryStore) {
  return library.list({}).map((e) => ({
    assetId: e.assetId,
    contentHash: e.contentHash,
    licenseStatus: (judgeLicense(e.license).menu === 'commercial' ? 'commercial'
      : judgeLicense(e.license).menu === 'noncommercial' ? 'noncommercial' : 'quarantined') as 'commercial' | 'noncommercial' | 'quarantined',
  }));
}

let txSeq = 0;
export async function submitTx(
  ex: CommandExecutor,
  commands: { type: string; params: Record<string, unknown> }[],
  label: string,
): Promise<void> {
  const tx: TransactionEnvelope = {
    transactionId: `exam-${label}-${++txSeq}`, actor: 'owner', baseRevision: ex.currentRevision,
    commands: commands.map((c) => ({ commandId: `exam-c-${++txSeq}`, type: c.type, params: c.params })),
  };
  const r = await ex.submitTransaction(tx);
  if (r.status !== 'committed') throw new Error(`transaction ${label} rejected: ${r.code} ${r.message ?? ''}`);
}

export interface RepairRound {
  round: number;
  geometryErrors: { type: string; objectId: string; evidence: string }[];
  qaErrors: { type: string; objectId: string; evidence: string }[];
  commandsApplied: number;
  revisionAfter: number;
}

export async function repairLoop(
  ex: CommandExecutor,
  library: LibraryStore,
  maxRounds = 8,
): Promise<{ rounds: RepairRound[]; geometry: ReturnType<typeof diagnoseScene>; qa: ReturnType<typeof diagnoseQa> }> {
  const rounds: RepairRound[] = [];
  for (let round = 1; round <= maxRounds; round++) {
    const geometry = diagnoseScene(ex.getState(), ex.currentRevision);
    const qa = diagnoseQa(ex.getState(), ex.currentRevision, {
      assetIndex: assetIndexOf(library), knownSceneIds: [SCENE_ID], commercialMode: true,
    });
    const geoErrors = geometry.issues.filter((i) => i.severity === 'error');
    const qaErrors = qa.issues.filter((i) => i.severity === 'error');
    if (geoErrors.length + qaErrors.length === 0) {
      return { rounds, geometry, qa };
    }
    const commands: { type: string; params: Record<string, unknown> }[] = [];
    if (geoErrors.length) {
      const plan = planBatchFix(geometry, geoErrors.map((i) => i.issueId), ex.getState(), ex.currentRevision);
      if (!plan.ok) throw new Error(`geometry plan rejected: ${JSON.stringify(plan.rejected)}`);
      commands.push(...plan.commands);
    }
    if (qaErrors.length) {
      const plan = planBatchFix(qaReportAsDiagnosticReport(qa), qaErrors.map((i) => i.issueId), ex.getState(), ex.currentRevision);
      if (!plan.ok) throw new Error(`qa plan rejected: ${JSON.stringify(plan.rejected)}`);
      commands.push(...plan.commands);
    }
    await submitTx(ex, commands, `repair-${round}`);
    rounds.push({
      round,
      geometryErrors: geoErrors.map((i) => ({ type: i.type, objectId: i.objectId, evidence: i.evidence })),
      qaErrors: qaErrors.map((i) => ({ type: i.type, objectId: i.objectId, evidence: i.evidence })),
      commandsApplied: commands.length,
      revisionAfter: ex.currentRevision,
    });
  }
  throw new Error(`repair loop did not converge within ${maxRounds} rounds`);
}

// ---- playthrough helpers -------------------------------------------------------

export function frame(held: string[] = [], pressed: string[] = [], lookYaw = 0): InputFrame {
  return { held: new Set(held as never[]), pressed: new Set(pressed as never[]), lookYaw, lookPitch: 0 };
}
export function wrapAngle(a: number): number {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
}
export function walkTo(rt: GameRuntime, x: number, z: number, maxFrames = 60 * 40, tol = 1.4): boolean {
  const player = rt.player!;
  let stuck = 0;
  let last = { ...player.position };
  for (let i = 0; i < maxFrames; i++) {
    const p = player.position;
    const dx = x - p.x, dz = z - p.z;
    if (Math.hypot(dx, dz) <= tol) return true;
    const lookYaw = wrapAngle(player.yaw - Math.atan2(-dx, -dz));
    rt.step(FIXED_DT, frame(stuck > 40 ? ['moveForward', 'moveRight'] : ['moveForward'], [], lookYaw));
    if (Math.hypot(p.x - last.x, p.z - last.z) < 0.02) stuck++; else stuck = 0;
    last = { ...player.position };
  }
  const p = player.position;
  return Math.hypot(x - p.x, z - p.z) <= tol + 1;
}
export function settle(rt: GameRuntime, frames = 30): void {
  for (let i = 0; i < frames; i++) rt.step(FIXED_DT, frame());
}
export async function interact(rt: GameRuntime): Promise<void> {
  rt.step(FIXED_DT, frame([], ['interact']));
  await rt.flushScripts();
  settle(rt, 5);
  await rt.flushScripts();
}
export async function loadRuntime(scene: SceneData): Promise<GameRuntime> {
  const rt = new GameRuntime();
  await rt.load(structuredClone(scene));
  settle(rt);
  await rt.flushScripts();
  settle(rt, 5);
  await rt.flushScripts();
  return rt;
}
export function gateYOf(rt: GameRuntime, gateId: string): number {
  return (rt.renderScene!.entities[gateId]!.components['Transform']!['position'] as { y: number }).y;
}
export function messageTexts(rt: GameRuntime): string[] {
  return rt.events.filter((e) => e.type === 'message').map((e) => (e as { text: string }).text);
}
