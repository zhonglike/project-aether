// G15-A A2 checkpoint bidirectional round-trip harness (TS side).
//
// Proves the TS checkpoint directory layout (manifest.json + snapshots/ +
// wal/ segments + executor-state.json, see store.ts/checkpoint.ts) round-
// trips through SceneStore + CommandExecutor recovery, and gives the
// coordinator the exact fields to compare against a Rust-written or
// Rust-read directory later (checkpoint 双向兼容 is an A2 exit gate).
//
// Modes:
//   ts-write <dir> [--slice adventure|racing|vn]
//     Create a fresh store in <dir>, run the slice's deterministic command
//     stream with a mid-stream and a final checkpoint, print
//     {stateHash, revision, permissionEpoch, logSeq, ...} JSON and write
//     a sibling sidecar <dir>.a2-roundtrip.json (slice + terminal envelope
//     + expected fields) for ts-read.
//   ts-read <dir> [--expect <json-file>]
//     Load the store, recover the executor, print the same fields, then
//     retry the terminal command (same commandId + payload): recovery
//     must return the original committed result with hash/revision
//     unchanged (idempotent convergence). With --expect (or the sidecar),
//     compares stateHash/revision/permissionEpoch/logSeq and exits 1 on
//     mismatch.
//   selftest
//     Runs ts-write + ts-read for all three slices in temp dirs and
//     asserts self-consistency. Prints PASS lines.
//
// All slice commands stay inside the A2 ported subset so the same
// directories can be replayed by the Rust authority later.
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

import {
  builtinRegistry, emptyScene, emptyEntity, CommandExecutor,
  normalizeStateMachine,
  type SceneData, type CommandEnvelope,
} from '../../packages/engine-core/src/index.js';
import { SceneStore } from '../../packages/engine-core/src/node.js';

type SliceName = 'adventure' | 'racing' | 'vn';

interface RoundtripFields {
  slice: SliceName;
  stateHash: string;
  revision: number;
  permissionEpoch: number;
  logSeq: number;
}

interface Sidecar {
  slice: SliceName;
  terminalEnvelope: CommandEnvelope;
  expected: RoundtripFields;
}

const GRANTS: Record<string, string[]> = {
  owner: ['scene.edit', 'scene.force-undo', 'scene.admin'],
  alice: ['scene.edit'],
  bob: ['scene.edit'],
};

const TUNING = {
  mass: 1200, engineForce: 8000, brakeForce: 6000, reverseForce: 3000,
  maxSteerAngleDeg: 35, suspensionStiffness: 30,
  suspensionDampingRelaxation: 2.3, suspensionDampingCompression: 4.4,
  suspensionRestLength: 0.3, wheelRadius: 0.35, wheelBase: 2.7,
  trackWidth: 1.6, frictionSlip: 1.4, centerOfMassY: -0.2,
};

// Racing sample provenance: packages/engine-core/test/racing.test.ts
// TEST_DB (vehicles/tuning/checkpoint positions cp0-cp2), truncated to
// 3 checkpoints with laps=1, countdownSteps=0 (same as golden generate).
const RACING_DB = {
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

function adventureScene(): SceneData {
  const registry = builtinRegistry();
  const scene = emptyScene('a2-ckpt-adventure', 'A2 Checkpoint Adventure');
  const hero = emptyEntity('hero', 'Hero');
  hero.components['Transform'] = registry.create('Transform', { position: { x: 1, y: 0, z: 2 } });
  hero.components['Animator'] = registry.create('Animator', {
    stateMachine: normalizeStateMachine({
      initialState: 'idle',
      parameters: [{ name: 'speed', type: 'float', default: 0 }],
      states: [{ name: 'idle', clip: 'idle' }, { name: 'run', clip: 'run' }],
      transitions: [{ from: 'idle', to: 'run', conditions: [{ param: 'speed', op: '>', value: 0.1 }] }],
    }),
    currentState: 'idle', parameters: { speed: 0 },
  });
  scene.entities['hero'] = hero;
  return scene;
}

function racingScene(): SceneData {
  const registry = builtinRegistry();
  const scene = emptyScene('a2-ckpt-racing', 'A2 Checkpoint Racing');
  for (const [id, racerId, vehicleId, isAi, x] of [
    ['racer-a-ent', 'r1', 'car-a', false, -2],
    ['racer-b-ent', 'r2', 'car-b', true, 2],
  ] as const) {
    const e = emptyEntity(id, id);
    e.components['Transform'] = registry.create('Transform', { position: { x, y: 0, z: 0 } });
    e.components['RacingEntry'] = registry.create('RacingEntry', {
      racerId, vehicleId, isAi, displayName: racerId,
    });
    scene.entities[id] = e;
  }
  return scene;
}

function vnScene(): SceneData {
  const scene = emptyScene('a2-ckpt-vn', 'A2 Checkpoint VN');
  scene.settings['vn.story'] = { title: 'Checkpoint VN Sample', chapter: 1 };
  return scene;
}

const SLICES: Record<SliceName, { scene: () => SceneData; run: (ex: CommandExecutor, cmd: CmdFn, checkpoint: () => void) => Promise<CommandEnvelope> }> = {
  adventure: {
    scene: adventureScene,
    run: async (ex, cmd, checkpoint) => {
      await mustCommit(ex, cmd({ type: 'entity.create', params: { entityId: 'companion', name: 'Companion', tags: ['npc'] } }));
      await mustCommit(ex, cmd({ type: 'entity.rename', params: { entityId: 'hero', name: 'Hero Checkpointed' } }));
      await mustCommit(ex, cmd({ type: 'component.set', params: { entityId: 'hero', componentType: 'Transform', fields: { position: { x: 4, y: 0, z: 4 } } } }));
      checkpoint(); // mid-stream checkpoint
      await mustCommit(ex, cmd({ type: 'animation.setState', params: { entityId: 'hero', state: 'run' } }));
      await mustCommit(ex, cmd({ type: 'animation.setParameter', params: { entityId: 'hero', name: 'speed', value: 3.25 } }));
      await mustCommit(ex, cmd({ type: 'terrain.setHeight', params: { x0: 0, z0: 0, x1: 2, z1: 2, height: 5 } }));
      await mustCommit(ex, cmd({ type: 'scene.incrementCounter', actor: 'alice', params: { key: 'adventure.coins', by: 10 } }));
      await ex.revokePermission('alice', 'scene.edit'); // permissionEpoch -> 1, must survive checkpoint
      const terminal = cmd({ type: 'scene.setSetting', params: { key: 'adventure.done', value: true } });
      await mustCommit(ex, terminal);
      checkpoint(); // final checkpoint
      return terminal;
    },
  },
  racing: {
    scene: racingScene,
    run: async (ex, cmd, checkpoint) => {
      await mustCommit(ex, cmd({ type: 'racing.setDatabase', params: { database: structuredClone(RACING_DB) } }));
      await mustCommit(ex, cmd({ type: 'racing.startRace', params: { trackId: 'a2-oval', laps: 1 } }));
      await mustCommit(ex, cmd({ type: 'racing.checkpointPass', params: { racerId: 'r1', checkpointId: 'cp1', atStep: 10 } }));
      checkpoint();
      await mustCommit(ex, cmd({ type: 'racing.checkpointPass', params: { racerId: 'r2', checkpointId: 'cp1', atStep: 12 } }));
      await mustCommit(ex, cmd({ type: 'racing.pause', params: { atStep: 20 } }));
      await mustCommit(ex, cmd({ type: 'racing.resume', params: { atStep: 20 } }));
      await mustCommit(ex, cmd({ type: 'racing.checkpointPass', params: { racerId: 'r1', checkpointId: 'cp2', atStep: 30 } }));
      await mustCommit(ex, cmd({ type: 'racing.checkpointPass', params: { racerId: 'r1', checkpointId: 'cp0', atStep: 40 } }));
      await mustCommit(ex, cmd({ type: 'racing.checkpointPass', params: { racerId: 'r2', checkpointId: 'cp2', atStep: 45 } }));
      await mustCommit(ex, cmd({ type: 'racing.checkpointPass', params: { racerId: 'r2', checkpointId: 'cp0', atStep: 50 } }));
      const terminal = cmd({ type: 'racing.settle', params: { atStep: 50 } });
      await mustCommit(ex, terminal);
      checkpoint();
      return terminal;
    },
  },
  vn: {
    scene: vnScene,
    run: async (ex, cmd, checkpoint) => {
      await mustCommit(ex, cmd({ type: 'scene.setSetting', params: { key: 'vn.affection', value: 10 } }));
      await mustCommit(ex, cmd({ type: 'scene.setSetting', params: { key: 'vn.choice', value: 'harbor' } }));
      await mustCommit(ex, cmd({ type: 'entity.create', params: { entityId: 'stage-narrator', name: 'Narrator' } }));
      checkpoint();
      await mustCommit(ex, cmd({ type: 'scene.incrementCounter', params: { key: 'vn.affection', by: 25 } }));
      await mustCommit(ex, cmd({ type: 'scene.setSetting', params: { key: 'vn.flags', value: { metAtHarbor: true, promised: true } } }));
      await mustCommit(ex, cmd({ type: 'scene.incrementCounter', params: { key: 'vn.affection', by: 40 } }));
      const terminal = cmd({ type: 'scene.setSetting', params: { key: 'vn.ending', value: 'true-end' } });
      await mustCommit(ex, terminal);
      checkpoint();
      return terminal;
    },
  },
};

type CmdFn = (partial: Partial<CommandEnvelope> & { type: string }) => CommandEnvelope;

async function mustCommit(ex: CommandExecutor, envelope: CommandEnvelope): Promise<void> {
  const r = await ex.submit(envelope);
  if (r.status !== 'committed') {
    throw new Error(`command ${envelope.type} (${envelope.commandId}) rejected: ${r.code} ${r.message}`);
  }
}

function sidecarPath(dir: string): string {
  return `${dir.replace(/\/+$/, '')}.a2-roundtrip.json`;
}

async function openExecutor(dir: string, genesisScene: SceneData): Promise<{ store: SceneStore; ex: CommandExecutor }> {
  const store = new SceneStore(dir);
  if (!store.exists()) store.create(genesisScene);
  const ex = new CommandExecutor({
    initialScene: genesisScene, registry: builtinRegistry(), persistence: store,
    assets: store.assets, initialGrants: structuredClone(GRANTS),
  });
  await ex.recover();
  return { store, ex };
}

async function tsWrite(dir: string, slice: SliceName): Promise<Sidecar> {
  const def = SLICES[slice];
  const store = new SceneStore(dir);
  if (store.exists()) {
    store.close();
    throw new Error(`ts-write: ${dir} already contains a scene store (use a fresh directory)`);
  }
  store.close();
  const { store: opened, ex } = await openExecutor(dir, def.scene());
  let seq = 0;
  const cmd: CmdFn = (partial) => ({
    commandId: `a2ckpt-${slice}-${String(++seq).padStart(3, '0')}`,
    actor: 'owner', baseRevision: ex.currentRevision, params: {}, ...partial,
  });
  const checkpoint = (): void => {
    opened.checkpoint(ex.getState(), ex.currentRevision, ex.permissions.epoch, ex.exportCheckpointState());
  };
  const terminalEnvelope = await def.run(ex, cmd, checkpoint);
  const fields: RoundtripFields = {
    slice,
    stateHash: ex.getStateHash(),
    revision: ex.currentRevision,
    permissionEpoch: ex.permissions.epoch,
    logSeq: opened.walPosition().logSeq,
  };
  opened.close();
  const sidecar: Sidecar = { slice, terminalEnvelope, expected: fields };
  fs.writeFileSync(sidecarPath(dir), JSON.stringify(sidecar, null, 2) + '\n');
  return sidecar;
}

async function tsRead(dir: string, expectFile?: string): Promise<{ fields: RoundtripFields; converged: boolean; retryStatus: string }> {
  let sidecar: Sidecar | null = null;
  const expectPath = expectFile ?? sidecarPath(dir);
  if (existsSyncSafe(expectPath)) {
    sidecar = JSON.parse(fs.readFileSync(expectPath, 'utf8')) as Sidecar;
  }
  const slice: SliceName = sidecar?.slice ?? 'adventure';
  const { store, ex } = await openExecutor(dir, SLICES[slice].scene());
  const fields: RoundtripFields = {
    slice,
    stateHash: ex.getStateHash(),
    revision: ex.currentRevision,
    permissionEpoch: ex.permissions.epoch,
    logSeq: store.walPosition().logSeq,
  };
  let converged = false;
  let retryStatus = 'skipped (no terminal envelope known)';
  if (sidecar) {
    const retry = await ex.submit(structuredClone(sidecar.terminalEnvelope));
    retryStatus = retry.status;
    converged = retry.status === 'committed'
      && ex.getStateHash() === fields.stateHash
      && ex.currentRevision === fields.revision;
  }
  store.close();
  return { fields, converged, retryStatus };
}

function existsSyncSafe(p: string): boolean {
  try { return fs.existsSync(p); } catch { return false; }
}

function compareFields(actual: RoundtripFields, expected: RoundtripFields): string[] {
  const diffs: string[] = [];
  for (const key of ['stateHash', 'revision', 'permissionEpoch', 'logSeq'] as const) {
    if (actual[key] !== expected[key]) diffs.push(`${key}: actual ${String(actual[key])} != expected ${String(expected[key])}`);
  }
  return diffs;
}

function parseSlice(args: string[]): SliceName {
  const i = args.indexOf('--slice');
  const v = i >= 0 ? args[i + 1] : 'adventure';
  if (v !== 'adventure' && v !== 'racing' && v !== 'vn') throw new Error(`--slice must be adventure|racing|vn, got ${String(v)}`);
  return v;
}

async function selftest(): Promise<void> {
  let failures = 0;
  for (const slice of ['adventure', 'racing', 'vn'] as SliceName[]) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), `a2-ckpt-${slice}-`));
    try {
      const written = await tsWrite(dir, slice);
      const read = await tsRead(dir);
      const diffs = compareFields(read.fields, written.expected);
      const ok = diffs.length === 0 && read.converged;
      console.log(
        `selftest ${slice}: ${ok ? 'PASS' : 'FAIL'} ` +
        `(revision ${read.fields.revision}, logSeq ${read.fields.logSeq}, permissionEpoch ${read.fields.permissionEpoch}, ` +
        `stateHash ${read.fields.stateHash.slice(0, 16)}..., terminal retry ${read.retryStatus}, converged ${read.converged})`,
      );
      for (const d of diffs) console.log(`  diff: ${d}`);
      if (!ok) failures += 1;
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
      fs.rmSync(sidecarPath(dir), { force: true });
    }
  }
  if (failures > 0) {
    console.error(`checkpoint-roundtrip selftest: FAIL (${failures} slice(s))`);
    process.exit(1);
  }
  console.log('checkpoint-roundtrip selftest: PASS (3/3 slices)');
}

async function main(): Promise<void> {
  const [mode, dirArg, ...rest] = process.argv.slice(2);
  if (mode === 'selftest') {
    await selftest();
    return;
  }
  if (mode === 'ts-write') {
    if (!dirArg) throw new Error('usage: ts-write <dir> [--slice adventure|racing|vn]');
    const sidecar = await tsWrite(path.resolve(dirArg), parseSlice(rest));
    console.log(JSON.stringify({ mode: 'ts-write', dir: path.resolve(dirArg), ...sidecar.expected, sidecar: sidecarPath(path.resolve(dirArg)) }, null, 2));
    return;
  }
  if (mode === 'ts-read') {
    if (!dirArg) throw new Error('usage: ts-read <dir> [--expect <json-file>]');
    const dir = path.resolve(dirArg);
    const expectIdx = rest.indexOf('--expect');
    const expectFile = expectIdx >= 0 ? path.resolve(rest[expectIdx + 1]!) : undefined;
    const { fields, converged, retryStatus } = await tsRead(dir, expectFile);
    console.log(JSON.stringify({ mode: 'ts-read', dir, ...fields, terminalRetry: retryStatus, converged }, null, 2));
    const expectPath = expectFile ?? sidecarPath(dir);
    if (existsSyncSafe(expectPath)) {
      const expected = (JSON.parse(fs.readFileSync(expectPath, 'utf8')) as Sidecar).expected;
      const diffs = compareFields(fields, expected);
      if (diffs.length > 0 || !converged) {
        console.error(`ts-read: FAIL (${diffs.join('; ')}${converged ? '' : '; terminal retry did not converge'})`);
        process.exit(1);
      }
      console.log('ts-read: PASS (fields match expected, terminal retry converged)');
    }
    return;
  }
  throw new Error('usage: checkpoint-roundtrip.mts <ts-write|ts-read|selftest> ...');
}

main().catch((e: unknown) => {
  console.error(`checkpoint-roundtrip: FAILED: ${(e as Error).message}`);
  process.exit(1);
});
