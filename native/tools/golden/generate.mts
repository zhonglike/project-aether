// G15-A A2 golden parity package generator (TS baseline).
//
// Executes the A2 ported-subset command matrix against the real TS
// CommandExecutor (MemoryPersistence) and records, per step: envelope,
// result (status/code/revision/rebased), resultingStateHash and
// permissionEpoch. Output: native/golden/a2-parity/{manifest.json,
// initial-scene.json, vectors.json, expected.json}. The Rust
// aether-golden comparator replays the same steps and must match every
// L0 field byte-for-byte (docs/g15a/GOLDEN_TESTS.md).
//
// Self-check: the suite runs twice on fresh executors and the two runs
// must be canonically identical (same input -> same output), else exit 1.
// Every step also asserts its expected status/code, so a TS behavior
// change fails generation loudly instead of silently rewriting goldens.
//
// Usage:
//   ./node_modules/.bin/tsx native/tools/golden/generate.mts          (write)
//   ./node_modules/.bin/tsx native/tools/golden/generate.mts --check  (verify on-disk package)
//
// Sample data provenance (no invented fields):
// - Racing vehicles/tuning and checkpoint positions cp0..cp2 come from
//   packages/engine-core/test/racing.test.ts TEST_DB. Per the A2 spec the
//   track is truncated to 3 checkpoints, laps=1, countdownSteps=0 (valid
//   ranges per validateRacingDatabase) for step-addressed determinism.
// - Animator state machine follows animation.ts AnimStateMachineDef and
//   is normalized with the real normalizeStateMachine().
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execSync } from 'node:child_process';

import {
  builtinRegistry, emptyScene, emptyEntity, CommandExecutor, MemoryPersistence,
  canonicalStringify, stateHash, deserializeScene, validateSceneData,
  normalizeStateMachine, sha256Hex, crc32, ERR,
  type SceneData, type CommandEnvelope, type TransactionEnvelope, type SubmitResult,
  type RacingDatabase,
} from '../../../packages/engine-core/src/index.js';
import {
  GENESIS_HASH, segmentName, computeRecordHash,
} from '../../../packages/engine-core/src/node.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const OUT_DIR = join(ROOT, 'native/golden/a2-parity');

const PORTED = new Set([
  'entity.create', 'entity.delete', 'entity.rename', 'entity.setParent',
  'entity.setTags', 'entity.setFlags', 'component.set', 'component.remove',
  'scene.setSetting', 'scene.incrementCounter', 'terrain.setHeight',
  'animation.setState', 'animation.setParameter', 'animation.setPlayback',
  'racing.setDatabase', 'racing.startRace', 'racing.checkpointPass',
  'racing.pause', 'racing.resume', 'racing.respawn', 'racing.settle',
]);

const INITIAL_GRANTS: Record<string, string[]> = {
  owner: ['scene.edit', 'scene.force-undo', 'scene.admin'],
  alice: ['scene.edit'],
  bob: ['scene.edit'],
  mallory: [],
};

// ---- Racing sample database (see provenance note above) ---------------------

const TUNING = {
  mass: 1200, engineForce: 8000, brakeForce: 6000, reverseForce: 3000,
  maxSteerAngleDeg: 35, suspensionStiffness: 30,
  suspensionDampingRelaxation: 2.3, suspensionDampingCompression: 4.4,
  suspensionRestLength: 0.3, wheelRadius: 0.35, wheelBase: 2.7,
  trackWidth: 1.6, frictionSlip: 1.4, centerOfMassY: -0.2,
};

const RACING_DB: RacingDatabase = {
  tracks: [{
    id: 'a2-oval', name: 'A2 Oval', defaultLaps: 1,
    checkpoints: [
      { id: 'cp0', position: { x: 0, y: 0, z: 0 }, radius: 6, name: 'Start' },
      { id: 'cp1', position: { x: 100, y: 0, z: 0 }, radius: 8 },
      { id: 'cp2', position: { x: 100, y: 0, z: 100 }, radius: 8 },
    ],
  }],
  vehicles: [
    { id: 'car-a', name: 'Car A', tuning: TUNING },
    { id: 'car-b', name: 'Car B', tuning: { ...TUNING, mass: 900, engineForce: 10000 } },
  ],
  rules: { defaultLaps: 1, countdownSteps: 0, maxRacers: 4 },
};

// ---- Initial scene ------------------------------------------------------------

function buildInitialScene(): SceneData {
  const registry = builtinRegistry();
  const scene = emptyScene('g15a-a2-parity', 'G15-A A2 Parity');
  const sm = normalizeStateMachine({
    initialState: 'idle',
    parameters: [
      { name: 'speed', type: 'float', default: 0 },
      { name: 'grounded', type: 'bool', default: true },
    ],
    states: [
      { name: 'idle', clip: 'idle' },
      { name: 'run', clip: 'run' },
    ],
    transitions: [
      { from: 'idle', to: 'run', conditions: [{ param: 'speed', op: '>', value: 0.1 }] },
      { from: 'run', to: 'idle', conditions: [{ param: 'speed', op: '<=', value: 0.1 }] },
    ],
  });
  const hero = emptyEntity('hero', 'Hero');
  hero.components['Transform'] = registry.create('Transform', { position: { x: 1, y: 0, z: 2 } });
  hero.components['Animator'] = registry.create('Animator', {
    stateMachine: sm, currentState: 'idle', parameters: { speed: 0, grounded: true },
  });
  scene.entities['hero'] = hero;

  const companion = emptyEntity('companion', 'Companion');
  companion.tags = ['npc'];
  companion.components['Transform'] = registry.create('Transform', { position: { x: -2, y: 0, z: 3 } });
  scene.entities['companion'] = companion;

  const anchor = emptyEntity('parent-anchor', 'Parent Anchor');
  anchor.components['Transform'] = registry.create('Transform', { position: { x: 0, y: 0, z: 0 } });
  scene.entities['parent-anchor'] = anchor;

  const tempParent = emptyEntity('temp-parent', 'Temp Parent');
  tempParent.components['Transform'] = registry.create('Transform');
  scene.entities['temp-parent'] = tempParent;
  const tempChild = emptyEntity('temp-child', 'Temp Child', 'temp-parent');
  tempChild.components['Transform'] = registry.create('Transform');
  scene.entities['temp-child'] = tempChild;

  const racerA = emptyEntity('racer-a-ent', 'Racer A');
  racerA.components['Transform'] = registry.create('Transform', { position: { x: -2, y: 0, z: 0 } });
  racerA.components['RacingEntry'] = registry.create('RacingEntry', {
    racerId: 'r1', vehicleId: 'car-a', isAi: false, displayName: 'Racer One',
  });
  scene.entities['racer-a-ent'] = racerA;
  const racerB = emptyEntity('racer-b-ent', 'Racer B');
  racerB.components['Transform'] = registry.create('Transform', { position: { x: 2, y: 0, z: 0 } });
  racerB.components['RacingEntry'] = registry.create('RacingEntry', {
    racerId: 'r2', vehicleId: 'car-b', isAi: true, displayName: 'Racer Two',
  });
  scene.entities['racer-b-ent'] = racerB;

  // The initial scene must survive the real load path unchanged.
  const roundTripped = validateSceneData(JSON.parse(JSON.stringify(scene)) as unknown);
  if (stateHash(roundTripped) !== stateHash(scene)) {
    throw new Error('initial scene does not round-trip through validateSceneData');
  }
  return scene;
}

// ---- Step recording -------------------------------------------------------------

interface StepResult { status: string; code: string | null; revision: number; rebased: boolean }
interface StepRecord {
  index: number;
  id: string;
  kind: 'command' | 'transaction' | 'permission';
  note: string;
  envelope: unknown;
  result: StepResult;
  resultingStateHash: string;
  permissionEpoch: number;
  revisionAfter: number;
  rustExpected: StepResult;
}

interface Expectation { status: 'committed' | 'rejected'; code?: string; rebased?: boolean }

function toStepResult(r: SubmitResult, revisionAfter: number): StepResult {
  return {
    status: r.status,
    code: r.status === 'rejected' ? r.code : null,
    revision: revisionAfter,
    rebased: r.status === 'committed' && r.rebased === true,
  };
}

async function runSuite(initialScene: SceneData): Promise<{ steps: StepRecord[]; executor: CommandExecutor }> {
  const persistence = new MemoryPersistence(initialScene);
  const ex = new CommandExecutor({
    initialScene, registry: builtinRegistry(), persistence,
    initialGrants: structuredClone(INITIAL_GRANTS),
  });
  const steps: StepRecord[] = [];
  let seq = 0;
  const nextId = (): string => `g15a-${String(++seq).padStart(3, '0')}`;
  const cur = (): number => ex.currentRevision;

  function record(
    kind: StepRecord['kind'], note: string, envelope: unknown,
    result: StepResult, expect?: Expectation, rustOverride?: StepResult,
  ): StepRecord {
    if (expect) {
      if (result.status !== expect.status) {
        throw new Error(`step "${note}": expected ${expect.status}, got ${result.status} (${result.code ?? ''})`);
      }
      if (expect.code !== undefined && result.code !== expect.code) {
        throw new Error(`step "${note}": expected code ${expect.code}, got ${result.code ?? 'null'}`);
      }
      if (expect.rebased !== undefined && result.rebased !== expect.rebased) {
        throw new Error(`step "${note}": expected rebased=${expect.rebased}, got ${result.rebased}`);
      }
    }
    const rec: StepRecord = {
      index: steps.length,
      id: `s${String(steps.length + 1).padStart(3, '0')}`,
      kind, note, envelope,
      result,
      resultingStateHash: ex.getStateHash(),
      permissionEpoch: ex.permissions.epoch,
      revisionAfter: ex.currentRevision,
      rustExpected: rustOverride ?? result,
    };
    steps.push(rec);
    return rec;
  }

  async function submit(note: string, envelope: CommandEnvelope, expect?: Expectation): Promise<SubmitResult> {
    const r = await ex.submit(envelope);
    const result = toStepResult(r, ex.currentRevision);
    const unported = !PORTED.has(envelope.type);
    const rustOverride: StepResult | undefined = unported
      ? { status: 'rejected', code: ERR.UNKNOWN_COMMAND, revision: result.revision, rebased: false }
      : undefined;
    record('command', note, envelope, result, expect, rustOverride);
    return r;
  }

  function env(partial: Partial<CommandEnvelope> & { type: string }): CommandEnvelope {
    return { commandId: nextId(), actor: 'owner', baseRevision: cur(), params: {}, ...partial };
  }

  async function tx(note: string, envelope: TransactionEnvelope, expect?: Expectation): Promise<SubmitResult> {
    const r = await ex.submitTransaction(envelope);
    record('transaction', note, envelope, toStepResult(r, ex.currentRevision), expect);
    return r;
  }

  async function perm(note: string, action: 'grant' | 'revoke', actor: string, capability: string): Promise<void> {
    if (action === 'revoke') await ex.revokePermission(actor, capability);
    else await ex.grantPermission(actor, capability);
    record('permission', note, { kind: 'permission', action, actor, capability },
      { status: 'committed', code: null, revision: cur(), rebased: false }, { status: 'committed' });
  }

  // -- A. Accept paths for every ported command --------------------------------
  await submit('entity.create accept', env({
    type: 'entity.create',
    params: { entityId: 'new-entity', name: 'New Entity', tags: ['quest'], components: { Transform: { position: { x: 3, y: 0, z: 3 } } } },
  }), { status: 'committed' });
  await submit('entity.rename accept', env({ type: 'entity.rename', params: { entityId: 'hero', name: 'Hero Renamed' } }), { status: 'committed' });
  await submit('entity.setTags accept', env({ type: 'entity.setTags', params: { entityId: 'hero', tags: ['player', 'hero'] } }), { status: 'committed' });
  await submit('entity.setFlags accept', env({ type: 'entity.setFlags', params: { entityId: 'companion', visible: false, layer: 'Gameplay' } }), { status: 'committed' });
  await submit('entity.setParent accept', env({ type: 'entity.setParent', params: { entityId: 'companion', parentId: 'parent-anchor' } }), { status: 'committed' });
  await submit('component.set accept (Transform.position)', env({
    type: 'component.set', params: { entityId: 'hero', componentType: 'Transform', fields: { position: { x: 5, y: 0, z: 5 } } },
  }), { status: 'committed' });
  await submit('component.set accept (new MeshRenderer)', env({
    type: 'component.set', params: { entityId: 'companion', componentType: 'MeshRenderer', fields: { primitive: 'box', material: 'default' } },
  }), { status: 'committed' });
  await submit('component.remove accept', env({ type: 'component.remove', params: { entityId: 'companion', componentType: 'MeshRenderer' } }), { status: 'committed' });
  await submit('component.remove absent component is a committed no-op', env({
    type: 'component.remove', params: { entityId: 'hero', componentType: 'NoSuchComponent' },
  }), { status: 'committed' });
  await submit('scene.setSetting accept', env({ type: 'scene.setSetting', params: { key: 'a2.mode', value: 'parity' } }), { status: 'committed' });
  await submit('scene.incrementCounter accept (by=2)', env({ type: 'scene.incrementCounter', params: { key: 'a2.counter', by: 2 } }), { status: 'committed' });
  await submit('scene.incrementCounter accept (default by=1)', env({ type: 'scene.incrementCounter', params: { key: 'a2.counter' } }), { status: 'committed' });
  await submit('terrain.setHeight accept', env({ type: 'terrain.setHeight', params: { x0: 0, z0: 0, x1: 1, z1: 1, height: 3 } }), { status: 'committed' });
  await submit('animation.setState accept', env({ type: 'animation.setState', params: { entityId: 'hero', state: 'run' } }), { status: 'committed' });
  await submit('animation.setParameter accept (float)', env({ type: 'animation.setParameter', params: { entityId: 'hero', name: 'speed', value: 2.5 } }), { status: 'committed' });
  await submit('animation.setParameter accept (bool)', env({ type: 'animation.setParameter', params: { entityId: 'hero', name: 'grounded', value: false } }), { status: 'committed' });
  await submit('animation.setPlayback accept', env({ type: 'animation.setPlayback', params: { entityId: 'hero', playing: false, speed: 0.5 } }), { status: 'committed' });

  // -- B. Reject paths ------------------------------------------------------------
  const dupCreate = env({ type: 'entity.create', params: { entityId: 'hero', name: 'Duplicate Hero' } });
  await submit('entity.create duplicate id', dupCreate, { status: 'rejected', code: ERR.ENTITY_EXISTS });
  await submit('entity.create with missing parent', env({
    type: 'entity.create', params: { entityId: 'orphan-x', name: 'Orphan X', parentId: 'missing-parent' },
  }), { status: 'rejected', code: ERR.UNKNOWN_ENTITY });
  await submit('entity.rename missing entity', env({ type: 'entity.rename', params: { entityId: 'missing-entity', name: 'Ghost' } }),
    { status: 'rejected', code: ERR.UNKNOWN_ENTITY });
  await submit('entity.rename non-string name', env({ type: 'entity.rename', params: { entityId: 'hero', name: 42 } }),
    { status: 'rejected', code: ERR.VALIDATION });
  await submit('entity.setParent self-cycle', env({ type: 'entity.setParent', params: { entityId: 'hero', parentId: 'hero' } }),
    { status: 'rejected', code: ERR.VALIDATION });
  await submit('entity.setTags non-array tags', env({ type: 'entity.setTags', params: { entityId: 'hero', tags: 'player' } }),
    { status: 'rejected', code: ERR.VALIDATION });
  await submit('entity.setFlags with no flags', env({ type: 'entity.setFlags', params: { entityId: 'hero' } }),
    { status: 'rejected', code: ERR.VALIDATION });
  await submit('component.set invalid vec3 field', env({
    type: 'component.set', params: { entityId: 'hero', componentType: 'Transform', fields: { position: { x: 'bad', y: 0, z: 0 } } },
  }), { status: 'rejected', code: ERR.VALIDATION });
  await submit('component.set missing entity', env({
    type: 'component.set', params: { entityId: 'missing-entity', componentType: 'Transform', fields: { position: { x: 0, y: 0, z: 0 } } },
  }), { status: 'rejected', code: ERR.UNKNOWN_ENTITY });
  await submit('component.remove missing entity', env({ type: 'component.remove', params: { entityId: 'missing-entity', componentType: 'Transform' } }),
    { status: 'rejected', code: ERR.UNKNOWN_ENTITY });
  await submit('entity.delete missing entity', env({ type: 'entity.delete', params: { entityId: 'missing-entity' } }),
    { status: 'rejected', code: ERR.UNKNOWN_ENTITY });
  await submit('scene.incrementCounter on non-number setting', env({ type: 'scene.incrementCounter', params: { key: 'a2.mode' } }),
    { status: 'rejected', code: ERR.VALIDATION });
  await submit('terrain.setHeight non-number height', env({ type: 'terrain.setHeight', params: { x0: 0, z0: 0, x1: 0, z1: 0, height: 'high' } }),
    { status: 'rejected', code: ERR.VALIDATION });
  await submit('animation.setState undefined state', env({ type: 'animation.setState', params: { entityId: 'hero', state: 'fly' } }),
    { status: 'rejected', code: ERR.VALIDATION });
  await submit('animation.setParameter undefined parameter', env({ type: 'animation.setParameter', params: { entityId: 'hero', name: 'mana', value: 1 } }),
    { status: 'rejected', code: ERR.VALIDATION });
  await submit('animation.setParameter float given boolean', env({ type: 'animation.setParameter', params: { entityId: 'hero', name: 'speed', value: true } }),
    { status: 'rejected', code: ERR.VALIDATION });
  await submit('animation.setPlayback without Animator', env({ type: 'animation.setPlayback', params: { entityId: 'companion', playing: true } }),
    { status: 'rejected', code: ERR.VALIDATION });
  await submit('future baseRevision', env({ type: 'scene.setSetting', baseRevision: 9999, params: { key: 'a2.future', value: 1 } }),
    { status: 'rejected', code: ERR.INVALID_REVISION });
  await submit('actor without scene.edit', env({ type: 'scene.setSetting', actor: 'mallory', params: { key: 'a2.denied', value: 1 } }),
    { status: 'rejected', code: ERR.PERMISSION_DENIED });
  await submit('precondition failure', env({
    type: 'entity.rename', params: { entityId: 'hero', name: 'Nope' },
    preconditions: [{ kind: 'fieldEquals', entityId: 'hero', componentType: '@entity', field: 'name', value: 'Wrong' }],
  }), { status: 'rejected', code: ERR.PRECONDITION_FAILED });
  await submit('under-declared write footprint', env({
    type: 'entity.rename', params: { entityId: 'hero', name: 'Nope' }, declaredWriteSet: [],
  }), { status: 'rejected', code: ERR.FOOTPRINT_INCOMPLETE });

  // -- C. Idempotency ---------------------------------------------------------------
  const idemEnv: CommandEnvelope = {
    commandId: 'g15a-idem-1', actor: 'owner', baseRevision: cur(),
    type: 'scene.setSetting', params: { key: 'a2.idem', value: 1 },
  };
  const idemFirst = await submit('idempotency: first submission', idemEnv, { status: 'committed' });
  const revAfterIdem = cur();
  const idemReplay = await submit('idempotency: exact replay returns original result', structuredClone(idemEnv), { status: 'committed' });
  if (cur() !== revAfterIdem || JSON.stringify(idemFirst) !== JSON.stringify(idemReplay)) {
    throw new Error('idempotent replay changed revision or result');
  }
  await submit('idempotency: same commandId, different payload', { ...structuredClone(idemEnv), params: { key: 'a2.idem', value: 2 } },
    { status: 'rejected', code: ERR.IDEMPOTENCY_KEY_REUSE });
  await submit('idempotency: rejected decision is terminal', structuredClone(dupCreate),
    { status: 'rejected', code: ERR.ENTITY_EXISTS });

  // -- D. Rebase / conflict / stale read ----------------------------------------------
  const baseD = cur();
  await submit('rebase setup: alice renames hero', env({ type: 'entity.rename', actor: 'alice', baseRevision: baseD, params: { entityId: 'hero', name: 'AliceHero' } }),
    { status: 'committed' });
  await submit('rebase: disjoint stale write rebases', env({ type: 'entity.rename', actor: 'bob', baseRevision: baseD, params: { entityId: 'companion', name: 'BobCompanion' } }),
    { status: 'committed', rebased: true });
  await submit('conflict: stale write to same field', env({ type: 'entity.rename', actor: 'bob', baseRevision: baseD, params: { entityId: 'hero', name: 'BobHero' } }),
    { status: 'rejected', code: ERR.CONFLICT });
  await submit('stale counter setup', env({ type: 'scene.setSetting', params: { key: 'a2.counter2', value: 0 } }), { status: 'committed' });
  const baseCounter = cur();
  await submit('stale counter: alice increments', env({ type: 'scene.incrementCounter', actor: 'alice', baseRevision: baseCounter, params: { key: 'a2.counter2' } }),
    { status: 'committed' });
  // TS truth: incrementCounter's write set overlaps the intervening write,
  // so the executor reports CONFLICT (write hits take precedence over
  // stale-read hits). A genuine read-only overlap -> STALE_READ is covered
  // by the racing step below. Golden records actual TS behavior.
  await submit('stale counter: bob increments from stale base (TS: CONFLICT, write-set overlap)', env({
    type: 'scene.incrementCounter', actor: 'bob', baseRevision: baseCounter, params: { key: 'a2.counter2' },
  }), { status: 'rejected', code: ERR.CONFLICT });
  if (ex.getState().settings['a2.counter2'] !== 1) throw new Error('stale counter lost-update guard failed');

  // -- E. Transactions ------------------------------------------------------------------
  const tx1: TransactionEnvelope = {
    transactionId: 'g15a-tx-1', actor: 'owner', baseRevision: cur(),
    commands: [
      { commandId: 'g15a-tx-1-a', type: 'entity.create', params: { entityId: 'tx-entity', name: 'Tx Entity' } },
      { commandId: 'g15a-tx-1-b', type: 'entity.rename', params: { entityId: 'tx-entity', name: 'Tx Entity Renamed' } },
      { commandId: 'g15a-tx-1-c', type: 'scene.setSetting', params: { key: 'tx.key', value: 7 } },
    ],
  };
  await tx('transaction: multi-command commit as one revision', tx1, { status: 'committed' });
  const revBeforeTxFail = cur();
  const hashBeforeTxFail = ex.getStateHash();
  await tx('transaction: second command fails, whole batch rejected', {
    transactionId: 'g15a-tx-2', actor: 'owner', baseRevision: cur(),
    commands: [
      { commandId: 'g15a-tx-2-a', type: 'entity.create', params: { entityId: 'tx-entity-2', name: 'Tx Entity 2' } },
      { commandId: 'g15a-tx-2-b', type: 'entity.rename', params: { entityId: 'missing-entity', name: 'Ghost' } },
    ],
  }, { status: 'rejected', code: ERR.UNKNOWN_ENTITY });
  if (cur() !== revBeforeTxFail || ex.getStateHash() !== hashBeforeTxFail || ex.getState().entities['tx-entity-2'] !== undefined) {
    throw new Error('failed transaction was not atomic');
  }
  await tx('transaction: exact replay', structuredClone(tx1), { status: 'committed' });
  await tx('transaction: transactionId reuse with different payload', {
    transactionId: 'g15a-tx-1', actor: 'owner', baseRevision: cur(),
    commands: [{ commandId: 'g15a-tx-1-z', type: 'scene.setSetting', params: { key: 'tx.key', value: 8 } }],
  }, { status: 'rejected', code: ERR.IDEMPOTENCY_KEY_REUSE });

  // -- F. Permission revoke / grant --------------------------------------------------------
  await submit('permission: alice commits before revoke', env({ type: 'entity.rename', actor: 'alice', params: { entityId: 'companion', name: 'AliceAgain' } }),
    { status: 'committed' });
  await perm('permission: revoke alice scene.edit', 'revoke', 'alice', 'scene.edit');
  await submit('permission: alice rejected after revoke', env({ type: 'entity.rename', actor: 'alice', params: { entityId: 'companion', name: 'AliceBlocked' } }),
    { status: 'rejected', code: ERR.PERMISSION_REVOKED });
  await submit('permission: bob unaffected by alice revoke', env({ type: 'entity.rename', actor: 'bob', params: { entityId: 'companion', name: 'BobAgain' } }),
    { status: 'committed' });
  await perm('permission: grant alice scene.edit back', 'grant', 'alice', 'scene.edit');
  await submit('permission: alice commits after re-grant', env({ type: 'entity.rename', actor: 'alice', params: { entityId: 'companion', name: 'AliceBack' } }),
    { status: 'committed' });

  // -- G. Unported commands (Rust must answer UNKNOWN_COMMAND) -------------------------------
  await submit('unported: rpg.gainXp (TS rejects VALIDATION; Rust: UNKNOWN_COMMAND)', env({
    type: 'rpg.gainXp', params: { entityId: 'hero', amount: 10 },
  }), { status: 'rejected' });
  await submit('unported: voxel.setBlock (TS rejects; Rust: UNKNOWN_COMMAND)', env({
    type: 'voxel.setBlock', params: { entityId: 'hero', x: 0, y: 0, z: 0, block: 1 },
  }), { status: 'rejected' });
  await submit('unknown command type on both sides', env({ type: 'nope.nope', params: {} }),
    { status: 'rejected', code: ERR.UNKNOWN_COMMAND });

  // -- H. Racing (harbor slice) -----------------------------------------------------------------
  await submit('racing.startRace before setDatabase', env({ type: 'racing.startRace', params: { trackId: 'a2-oval' } }),
    { status: 'rejected', code: ERR.VALIDATION });
  await submit('racing.settle before setDatabase', env({ type: 'racing.settle', params: { atStep: 0 } }),
    { status: 'rejected', code: ERR.VALIDATION });
  const invalidDb = structuredClone(RACING_DB);
  invalidDb.vehicles[0]!.tuning.mass = 10;
  await submit('racing.setDatabase invalid tuning', env({ type: 'racing.setDatabase', params: { database: invalidDb } }),
    { status: 'rejected', code: ERR.VALIDATION });
  await submit('racing.setDatabase accept', env({ type: 'racing.setDatabase', params: { database: structuredClone(RACING_DB) } }),
    { status: 'committed' });
  await submit('racing.startRace unknown track', env({ type: 'racing.startRace', params: { trackId: 'missing-track' } }),
    { status: 'rejected', code: ERR.VALIDATION });
  await submit('racing.startRace accept (1 lap, countdown 0)', env({ type: 'racing.startRace', params: { trackId: 'a2-oval', laps: 1 } }),
    { status: 'committed' });
  await submit('racing.resume while running', env({ type: 'racing.resume', params: { atStep: 0 } }),
    { status: 'rejected', code: ERR.VALIDATION });
  await submit('racing.checkpointPass out of order', env({ type: 'racing.checkpointPass', params: { racerId: 'r1', checkpointId: 'cp2', atStep: 10 } }),
    { status: 'rejected', code: ERR.VALIDATION });
  await submit('racing.checkpointPass r1 cp1 @10', env({ type: 'racing.checkpointPass', params: { racerId: 'r1', checkpointId: 'cp1', atStep: 10 } }),
    { status: 'committed' });
  const baseRacing = cur();
  await submit('stale-read setup: intervening entity.create', env({
    type: 'entity.create', params: { entityId: 'trackside-prop', name: 'Trackside Prop' },
  }), { status: 'committed' });
  // racing footprint reads collection(scene.entities); the intervening
  // create writes existence(trackside-prop) which overlaps that read,
  // while the racing write (sceneSetting racing) does not overlap:
  // read-only hit -> STALE_READ.
  await submit('stale read: racing.checkpointPass from stale base', env({
    type: 'racing.checkpointPass', actor: 'bob', baseRevision: baseRacing,
    params: { racerId: 'r2', checkpointId: 'cp1', atStep: 12 },
  }), { status: 'rejected', code: ERR.STALE_READ });
  await submit('racing.checkpointPass r2 cp1 @12', env({ type: 'racing.checkpointPass', params: { racerId: 'r2', checkpointId: 'cp1', atStep: 12 } }),
    { status: 'committed' });
  await submit('racing.checkpointPass duplicate trigger r1 cp1 @13', env({ type: 'racing.checkpointPass', params: { racerId: 'r1', checkpointId: 'cp1', atStep: 13 } }),
    { status: 'committed' });
  await submit('racing.respawn unknown racer', env({ type: 'racing.respawn', params: { racerId: 'ghost' } }),
    { status: 'rejected', code: ERR.VALIDATION });
  await submit('racing.respawn r1', env({ type: 'racing.respawn', params: { racerId: 'r1' } }), { status: 'committed' });
  await submit('racing.pause @20', env({ type: 'racing.pause', params: { atStep: 20 } }), { status: 'committed' });
  await submit('racing.pause while paused', env({ type: 'racing.pause', params: { atStep: 20 } }),
    { status: 'rejected', code: ERR.VALIDATION });
  await submit('racing.checkpointPass while paused', env({ type: 'racing.checkpointPass', params: { racerId: 'r1', checkpointId: 'cp2', atStep: 20 } }),
    { status: 'rejected', code: ERR.VALIDATION });
  await submit('racing.resume @20', env({ type: 'racing.resume', params: { atStep: 20 } }), { status: 'committed' });
  await submit('racing.checkpointPass r1 cp2 @30', env({ type: 'racing.checkpointPass', params: { racerId: 'r1', checkpointId: 'cp2', atStep: 30 } }),
    { status: 'committed' });
  await submit('racing.checkpointPass r1 cp0 @40 (finish, lap 40)', env({ type: 'racing.checkpointPass', params: { racerId: 'r1', checkpointId: 'cp0', atStep: 40 } }),
    { status: 'committed' });
  await submit('racing.checkpointPass r2 cp2 @45', env({ type: 'racing.checkpointPass', params: { racerId: 'r2', checkpointId: 'cp2', atStep: 45 } }),
    { status: 'committed' });
  await submit('racing.checkpointPass r2 cp0 @50 (finish, lap 50)', env({ type: 'racing.checkpointPass', params: { racerId: 'r2', checkpointId: 'cp0', atStep: 50 } }),
    { status: 'committed' });
  await submit('racing.settle @50', env({ type: 'racing.settle', params: { atStep: 50 } }), { status: 'committed' });
  await submit('racing.settle again @50 (idempotent settlement)', env({ type: 'racing.settle', params: { atStep: 50 } }), { status: 'committed' });

  // -- I. Canonical float boundaries via scene.setSetting -----------------------------------------
  const floatSteps: [string, number][] = [
    ['negZero', -0], ['tenth', 0.1], ['big1e21', 1e21], ['small1e-7', 1e-7],
    ['beyondSafe', 9007199254740993], ['minSubnormal', 5e-324], ['maxFinite', 1.7976931348623157e308],
  ];
  for (const [name, value] of floatSteps) {
    await submit(`float boundary float.${name}`, env({ type: 'scene.setSetting', params: { key: `float.${name}`, value } }),
      { status: 'committed' });
  }
  await submit('float boundary set (single object)', env({
    type: 'scene.setSetting',
    params: {
      key: 'float.boundaries',
      value: {
        zero: 0, negZero: -0, one: 1, negOne: -1, tenth: 0.1, third: 1 / 3, sum: 0.1 + 0.2,
        big1e21: 1e21, below1e21: 999999999999999900000, small1eMinus6: 0.000001, small1eMinus7: 1e-7,
        maxSafe: 9007199254740991, beyondSafe: 9007199254740993, minSubnormal: 5e-324,
        minNormal: 2.2250738585072014e-308, maxFinite: 1.7976931348623157e308,
        pi: Math.PI, negPi: -Math.PI, exp300: 1.5e300, negExp300: 1.5e-300,
      },
    },
  }), { status: 'committed' });

  // -- J. Delete + final ----------------------------------------------------------------------------
  await submit('entity.delete accept (child reparented to null)', env({ type: 'entity.delete', params: { entityId: 'temp-parent' } }),
    { status: 'committed' });
  if (ex.getState().entities['temp-child']?.parentId !== null) throw new Error('delete did not reparent child to null');
  await submit('final marker', env({ type: 'scene.setSetting', params: { key: 'a2.done', value: true } }), { status: 'committed' });

  return { steps, executor: ex };
}

// ---- Canonical / migration / hash vectors -------------------------------------------------------------

function bitsOf(value: number): string {
  const buf = new DataView(new ArrayBuffer(8));
  buf.setFloat64(0, value, false);
  return '0x' + buf.getBigUint64(0, false).toString(16).padStart(16, '0');
}

function fromBits(hex: string): number {
  const buf = new DataView(new ArrayBuffer(8));
  buf.setBigUint64(0, BigInt(hex), false);
  return buf.getFloat64(0, false);
}

interface CanonicalVector {
  name: string;
  inputJson?: string;
  inputBits?: string;
  canonical: string;
  executable: boolean;
  note?: string;
}

function canonicalVectors(): CanonicalVector[] {
  const out: CanonicalVector[] = [];
  const floatBits: [string, string][] = [
    ['float.posZero', '0x0000000000000000'], ['float.negZero', '0x8000000000000000'],
    ['float.one', '0x3ff0000000000000'], ['float.tenth', bitsOf(0.1)],
    ['float.third', bitsOf(1 / 3)], ['float.sum', bitsOf(0.1 + 0.2)],
    ['float.pi', bitsOf(Math.PI)], ['float.big1e21', bitsOf(1e21)],
    ['float.below1e21', bitsOf(999999999999999900000)],
    ['float.small1e-6', bitsOf(0.000001)], ['float.small1e-7', bitsOf(1e-7)],
    ['float.maxSafe', bitsOf(9007199254740991)],
    ['float.minSubnormal', '0x0000000000000001'],
    ['float.minNormal', bitsOf(2.2250738585072014e-308)],
    ['float.maxFinite', bitsOf(1.7976931348623157e308)],
    ['float.nan', '0x7ff8000000000000'], ['float.nanPayload', '0x7ff0000000000001'],
    ['float.posInf', '0x7ff0000000000000'], ['float.negInf', '0xfff0000000000000'],
  ];
  for (const [name, bits] of floatBits) {
    out.push({ name, inputBits: bits, canonical: canonicalStringify(fromBits(bits)), executable: true });
  }
  const floatText: [string, string][] = [
    ['float.beyondSafeText', '9007199254740993'],
    ['float.subnormalText', '1e-320'],
    ['float.overflowText', '1e999'], ['float.negOverflowText', '-1e999'],
    ['float.underflowText', '1e-999'], ['float.negUnderflowText', '-1e-999'],
    ['float.expText', '1.5e300'], ['float.intText', '123456789012345680000'],
  ];
  for (const [name, text] of floatText) {
    out.push({ name, inputJson: text, canonical: canonicalStringify(JSON.parse(text) as number), executable: true });
  }
  const structural: [string, string][] = [
    ['struct.keyOrder', '{"b":1,"a":{"d":4,"c":3}}'],
    ['struct.utf16KeyOrder', '{"\\ufffd":2,"\\ud83d\\ude00":1}'],
    ['struct.arrayOrder', '[3,1,2]'],
    ['struct.numberInArray', '[0.1,1e21,-0]'],
    ['struct.stringEscapes', '{"s":"a\\"b\\\\c\\nd\\u0001e"}'],
    ['struct.unicodeRaw', '{"s":"中文😀"}'],
    ['struct.loneSurrogate', '{"s":"\\ud800"}'],
    ['struct.emptyObj', '{}'],
    ['struct.emptyArr', '[]'],
    ['struct.nestedNull', '{"a":null,"b":[null,true,false]}'],
  ];
  for (const [name, json] of structural) {
    out.push({ name, inputJson: json, canonical: canonicalStringify(JSON.parse(json) as unknown), executable: true });
  }
  out.push({
    name: 'struct.undefinedSkip',
    canonical: canonicalStringify({ a: undefined, b: 1 }),
    executable: false,
    note: 'TS in-memory only: object values that are undefined are skipped (WAL records with absent fields hash identically after JSON round-trip). JSON input can never produce undefined; Rust must apply the same rule to absent record fields.',
  });
  return out;
}

interface MigrationVector {
  name: string;
  input: unknown;
  expected: { status: 'ok'; canonical: string; stateHash: string } | { status: 'error'; code: string };
}

function migrationVectors(): MigrationVector[] {
  const transform = { position: { x: 1, y: 2, z: 3 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } };
  const inputs: [string, unknown][] = [
    ['migration.v0-array-entities', {
      formatVersion: 0, sceneId: 'mig-v0', name: 'Mig V0',
      entities: [{ id: 'e1', name: 'E1', parentId: null, tags: [], components: { Transform: transform } }],
    }],
    ['migration.v1-sparse-terrain', {
      formatVersion: 1, sceneId: 'mig-v1', name: 'Mig V1', settings: { k: 1 },
      entities: { e1: { id: 'e1', name: 'E1', parentId: null, tags: ['t'], components: { Transform: transform } } },
      terrain: { heights: { '0,0': 5, '1,0': 6, '0,1': 7, '2,2': 9 } },
    }],
    ['migration.v2-unknown-keys-preserved', {
      formatVersion: 2, sceneId: 'mig-v2', name: 'Mig V2', settings: {}, customUnknown: { nested: [1, 2] },
      entities: { e1: { id: 'e1', name: 'E1', parentId: null, tags: [], components: {}, extraKey: 'keep-me' } },
      terrain: { heights: {} },
    }],
    ['migration.future-version', { formatVersion: 99, sceneId: 'mig-future', name: 'Future', entities: {} }],
    ['migration.entity-id-mismatch', {
      formatVersion: 2, sceneId: 'mig-bad', name: 'Bad', settings: {},
      entities: { e1: { id: 'e2', name: 'E2', parentId: null, tags: [], components: {} } },
      terrain: { heights: {} },
    }],
  ];
  return inputs.map(([name, input]) => {
    try {
      const scene = deserializeScene(JSON.stringify(input));
      return { name, input, expected: { status: 'ok' as const, canonical: canonicalStringify(scene), stateHash: stateHash(scene) } };
    } catch (e) {
      const code = (e as { code?: string }).code ?? ERR.VALIDATION;
      return { name, input, expected: { status: 'error' as const, code } };
    }
  });
}

function hashVectors(initialScene: SceneData): Record<string, unknown>[] {
  const record = {
    kind: 'decision', commandId: 'g15a-hash-1', actor: 'owner', type: 'scene.setSetting',
    fingerprint: 'f'.repeat(64), status: 'rejected', code: 'VALIDATION_ERROR',
    message: 'hash vector', baseRevision: 0, permissionEpoch: 0,
  };
  return [
    { name: 'sha256.empty', input: '', sha256: sha256Hex('') },
    { name: 'sha256.abc', input: 'abc', sha256: sha256Hex('abc') },
    { name: 'crc32.123456789', input: '123456789', crc32: crc32(new TextEncoder().encode('123456789')) },
    { name: 'stateHash.initialScene', stateHash: stateHash(initialScene) },
    { name: 'wal.genesisHash', value: GENESIS_HASH },
    { name: 'wal.segmentName.1', value: segmentName(1) },
    { name: 'wal.segmentName.42', value: segmentName(42) },
    {
      name: 'wal.computeRecordHash.legacy', prevHash: GENESIS_HASH, logSeq: 1, record,
      recordHash: computeRecordHash(GENESIS_HASH, 1, record as never),
    },
    {
      name: 'wal.computeRecordHash.epoch0', prevHash: GENESIS_HASH, logSeq: 1, epoch: 0, record,
      recordHash: computeRecordHash(GENESIS_HASH, 1, record as never, 0),
    },
  ];
}

// ---- Package assembly -------------------------------------------------------------------------------------

interface GoldenPackage {
  initialScene: SceneData;
  vectors: Record<string, unknown>;
  expected: Record<string, unknown>;
}

async function buildPackage(): Promise<GoldenPackage> {
  const initialScene = buildInitialScene();
  const { steps, executor: ex } = await runSuite(initialScene);
  const finalState = ex.getState();
  const racing = (finalState.settings['racing'] ?? {}) as { race?: { phase?: string; results?: unknown } | null };
  const rejections = steps
    .filter((s) => s.result.status === 'rejected')
    .map((s) => ({
      step: s.id,
      commandId: (s.envelope as { commandId?: string; transactionId?: string }).commandId
        ?? (s.envelope as { transactionId?: string }).transactionId ?? null,
      type: (s.envelope as { type?: string }).type ?? 'transaction',
      code: s.result.code,
    }));
  const coveredPorted = new Set<string>();
  for (const s of steps) {
    const t = (s.envelope as { type?: string }).type;
    if (t && PORTED.has(t)) coveredPorted.add(t);
    for (const c of (s.envelope as { commands?: { type: string }[] }).commands ?? []) {
      if (PORTED.has(c.type)) coveredPorted.add(c.type);
    }
  }
  if (coveredPorted.size !== PORTED.size) {
    const missing = [...PORTED].filter((t) => !coveredPorted.has(t));
    throw new Error(`ported commands without golden coverage: ${missing.join(', ')}`);
  }
  const vectors = {
    suite: 'a2-parity',
    protocolVersion: 1,
    actors: INITIAL_GRANTS,
    steps,
    canonicalVectors: canonicalVectors(),
    migrationVectors: migrationVectors(),
    hashVectors: hashVectors(initialScene),
  };
  const expected = {
    suite: 'a2-parity',
    initialStateHash: stateHash(initialScene),
    finalStateHash: ex.getStateHash(),
    finalRevision: ex.currentRevision,
    permissionEpoch: ex.permissions.epoch,
    stepCount: steps.length,
    committedCount: steps.filter((s) => s.result.status === 'committed').length,
    rejectedCount: rejections.length,
    rejections,
    entityIds: Object.keys(finalState.entities).sort(),
    settings: {
      'a2.counter': finalState.settings['a2.counter'],
      'a2.counter2': finalState.settings['a2.counter2'],
      'a2.mode': finalState.settings['a2.mode'],
      'a2.done': finalState.settings['a2.done'],
      'tx.key': finalState.settings['tx.key'],
    },
    racing: { phase: racing.race?.phase ?? null, results: racing.race?.results ?? null },
  };
  return { initialScene, vectors, expected };
}

function prettyCanonical(value: unknown): string {
  return JSON.stringify(JSON.parse(canonicalStringify(value)) as unknown, null, 2) + '\n';
}

async function main(): Promise<void> {
  const check = process.argv.includes('--check');
  const pkg = await buildPackage();
  // Self-check: a second fresh run must be canonically identical.
  const pkg2 = await buildPackage();
  const fingerprint = (p: GoldenPackage): string => canonicalStringify({
    initialScene: p.initialScene, vectors: p.vectors, expected: p.expected,
  });
  if (fingerprint(pkg) !== fingerprint(pkg2)) {
    console.error('golden generate: SELF-CHECK FAILED (two runs differ)');
    process.exit(1);
  }
  const steps = (pkg.vectors['steps'] as StepRecord[]);
  if (check) {
    const files: [string, unknown][] = [
      ['initial-scene.json', pkg.initialScene],
      ['vectors.json', pkg.vectors],
      ['expected.json', pkg.expected],
    ];
    let ok = true;
    for (const [name, value] of files) {
      const path = join(OUT_DIR, name);
      if (!existsSync(path)) { console.error(`golden --check: missing ${name}`); ok = false; continue; }
      const onDisk = JSON.parse(readFileSync(path, 'utf8')) as unknown;
      if (canonicalStringify(onDisk) !== canonicalStringify(value)) {
        console.error(`golden --check: ${name} differs from regenerated package`);
        ok = false;
      }
    }
    if (!ok) process.exit(1);
    console.log(`golden --check: PASS (${steps.length} steps, finalRevision ${(pkg.expected as { finalRevision: number }).finalRevision})`);
    return;
  }
  mkdirSync(OUT_DIR, { recursive: true });
  let tsBaselineCommit = 'unknown';
  try {
    tsBaselineCommit = execSync('git rev-parse HEAD', { cwd: ROOT, encoding: 'utf8', timeout: 10000 }).trim();
  } catch { /* keep unknown */ }
  const manifest = {
    suite: 'a2-parity',
    generator: 'native/tools/golden/generate.mts',
    generatorVersion: '1.0.0',
    tsBaselineCommit,
    generatedAt: new Date().toISOString(),
    seed: 0,
    ruleVersion: 1,
    protocolVersion: 1,
    sceneFormatVersion: 2,
    stepCount: steps.length,
    portedCommands: [...PORTED],
    initialStateHash: (pkg.expected as { initialStateHash: string }).initialStateHash,
    finalStateHash: (pkg.expected as { finalStateHash: string }).finalStateHash,
    vectorsSha256: sha256Hex(canonicalStringify(pkg.vectors)),
    files: ['manifest.json', 'initial-scene.json', 'vectors.json', 'expected.json'],
    sampleSources: {
      racingDatabase: 'packages/engine-core/test/racing.test.ts TEST_DB (vehicles, tuning, checkpoint positions cp0-cp2); track truncated to 3 checkpoints, laps=1, countdownSteps=0 per A2 spec',
      animatorStateMachine: 'animation.ts AnimStateMachineDef, normalized via normalizeStateMachine()',
    },
  };
  writeFileSync(join(OUT_DIR, 'initial-scene.json'), prettyCanonical(pkg.initialScene));
  writeFileSync(join(OUT_DIR, 'vectors.json'), prettyCanonical(pkg.vectors));
  writeFileSync(join(OUT_DIR, 'expected.json'), prettyCanonical(pkg.expected));
  writeFileSync(join(OUT_DIR, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  const exp = pkg.expected as { finalRevision: number; committedCount: number; rejectedCount: number; finalStateHash: string };
  console.log(
    `golden generate: wrote ${OUT_DIR} (${steps.length} steps: ${exp.committedCount} committed, ${exp.rejectedCount} rejected; ` +
    `finalRevision ${exp.finalRevision}; finalStateHash ${exp.finalStateHash.slice(0, 16)}...; self-check PASS; baseline ${tsBaselineCommit.slice(0, 12)})`,
  );
}

main().catch((e: unknown) => {
  console.error(`golden generate: FAILED: ${(e as Error).message}`);
  process.exit(1);
});
