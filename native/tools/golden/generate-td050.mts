// G15-A TD-050 golden package generator (TS baseline).
//
// Covers the three TD-050 parity items ruled on in bridge #49, plus the
// TD-050(2) entropy fail-closed steps approved in bridge #51 (steps flagged
// entropyFailure run with globalThis.crypto removed on the TS side and with
// a failing UUID generator on the Rust side; both must produce the verbatim
// transient PERSISTENCE_FAULT rejection, zero WAL, and a successful retry
// of the same commandId/transactionId once entropy returns):
//  (2) entity.create default-ID injection semantics (UUID injected when
//      entityId is not a string; fingerprint over ORIGINAL params; WAL
//      records store canonical params; replay never re-injects);
//  (1) float parsing: parse -> canonical -> hash three-way vectors
//      (integers/floats/negative zero/exponents/overflow/subnormals/
//      rounding boundaries + JSON.parse rejection set), generated from
//      the real TS canonicalStringify/JSON.parse;
//  (4) lone-surrogate boundary: TS preserves lone surrogates in canonical
//      output; the Rust text path must match byte-for-byte, the Rust
//      Value path must fail closed by name, and a TS-encoded WAL frame
//      carrying a lone surrogate must be rejected by the Rust scanner
//      as CORRUPTED_RECORD (fail-closed, never silently accepted).
//
// The step suite runs against the real TS CommandExecutor. Generated
// UUIDs are random per run, so the self-check runs the suite twice and
// compares the packages after replacing each run's generated ids (in
// capture order) with GENID-n placeholders.
//
// Usage:
//   ./node_modules/.bin/tsx native/tools/golden/generate-td050.mts          (write)
//   ./node_modules/.bin/tsx native/tools/golden/generate-td050.mts --check  (verify)
//
// --check regenerates and compares modulo generated ids (the on-disk
// package pins one concrete id sequence; the Rust comparator replays
// with a deterministic generator fed those ids).
import { readFileSync, writeFileSync, mkdirSync, existsSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { execSync } from 'node:child_process';

import {
  builtinRegistry, emptyScene, emptyEntity, CommandExecutor, MemoryPersistence,
  canonicalStringify, stateHash, sha256Hex, crc32, ERR,
  type SceneData, type CommandEnvelope, type TransactionEnvelope, type SubmitResult,
} from '../../../packages/engine-core/src/index.js';
import {
  GENESIS_HASH, computeRecordHash, encodeFrame,
} from '../../../packages/engine-core/src/node.js';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const OUT_DIR = join(ROOT, 'native/golden/td050');

const INITIAL_GRANTS: Record<string, string[]> = {
  owner: ['scene.edit', 'scene.force-undo', 'scene.admin'],
};

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function buildInitialScene(): SceneData {
  const registry = builtinRegistry();
  const scene = emptyScene('g15a-td050', 'G15-A TD-050');
  const hero = emptyEntity('hero', 'Hero');
  hero.components['Transform'] = registry.create('Transform', { position: { x: 1, y: 0, z: 2 } });
  scene.entities['hero'] = hero;
  return scene;
}

// ---- Step suite ---------------------------------------------------------------

interface StepResult { status: string; code: string | null; revision: number; rebased: boolean }
interface StepRecord {
  index: number;
  id: string;
  kind: 'command' | 'transaction';
  note: string;
  envelope: unknown;
  result: StepResult;
  resultingStateHash: string;
  revisionAfter: number;
  /** WAL records appended by this step (0 for idempotent replays/rejections recorded as decisions have 1 decision record). */
  walRecords: unknown[];
  /** entityId captured from the canonical params of this step's commit, when the step injected one. */
  generatedId: string | null;
  /** TD-050(2) entropy fail-closed step: run with no secure random source. */
  entropyFailure?: boolean;
}

function toStepResult(r: SubmitResult, revisionAfter: number): StepResult {
  return {
    status: r.status,
    code: r.status === 'rejected' ? r.code : null,
    revision: revisionAfter,
    rebased: r.status === 'committed' && r.rebased === true,
  };
}

async function runSuite(initialScene: SceneData): Promise<{
  steps: StepRecord[]; executor: CommandExecutor; generatedIds: string[];
}> {
  const persistence = new MemoryPersistence(initialScene);
  const ex = new CommandExecutor({
    initialScene, registry: builtinRegistry(), persistence,
    initialGrants: structuredClone(INITIAL_GRANTS),
  });
  const steps: StepRecord[] = [];
  const generatedIds: string[] = [];

  function expect(cond: boolean, msg: string): void {
    if (!cond) throw new Error(`td050 suite: ${msg}`);
  }

  async function step(
    kind: 'command' | 'transaction', note: string, envelope: CommandEnvelope | TransactionEnvelope,
    want: { status: string; code?: string },
    opts: { entropyFailure?: boolean } = {},
  ): Promise<StepRecord> {
    const before = persistence.records.length;
    const realCrypto = globalThis.crypto;
    if (opts.entropyFailure) {
      Object.defineProperty(globalThis, 'crypto', { value: undefined, configurable: true, writable: true });
    }
    let r: SubmitResult;
    try {
      r = kind === 'transaction'
        ? await ex.submitTransaction(envelope as TransactionEnvelope)
        : await ex.submit(envelope as CommandEnvelope);
    } finally {
      if (opts.entropyFailure) {
        Object.defineProperty(globalThis, 'crypto', { value: realCrypto, configurable: true, writable: true });
      }
    }
    const result = toStepResult(r, ex.currentRevision);
    expect(result.status === want.status, `${note}: expected ${want.status}, got ${result.status} (${result.code ?? ''})`);
    if (want.code !== undefined) {
      expect(result.code === want.code, `${note}: expected code ${want.code}, got ${result.code ?? 'null'}`);
    }
    const walRecords = structuredClone(persistence.records.slice(before)) as unknown[];
    // Capture an injected id: a commit/transaction record whose canonical
    // params carry an entityId that the submitted params did not (as string).
    let generatedId: string | null = null;
    const submittedParams: Record<string, unknown>[] = kind === 'transaction'
      ? (envelope as TransactionEnvelope).commands.map((c) => c.params)
      : [(envelope as CommandEnvelope).params];
    for (const rec of walRecords as Record<string, unknown>[]) {
      const canonParams: Record<string, unknown>[] = rec['kind'] === 'transaction'
        ? (rec['commands'] as { params: Record<string, unknown> }[]).map((c) => c.params)
        : rec['kind'] === 'commit'
          ? [rec['params'] as Record<string, unknown>]
          : [];
      canonParams.forEach((cp, i) => {
        const sub = submittedParams[i];
        if (typeof cp['entityId'] === 'string' && typeof sub?.['entityId'] !== 'string') {
          generatedId = cp['entityId'] as string;
        }
      });
    }
    if (generatedId !== null) {
      expect(UUID_RE.test(generatedId), `${note}: injected id ${generatedId} is not a v4 UUID`);
      expect(!generatedIds.includes(generatedId), `${note}: duplicate generated id ${generatedId}`);
      expect(ex.getState().entities[generatedId] !== undefined, `${note}: generated entity missing from state`);
      generatedIds.push(generatedId);
    }
    const rec: StepRecord = {
      index: steps.length,
      id: `t${String(steps.length + 1).padStart(3, '0')}`,
      kind, note, envelope,
      result,
      resultingStateHash: ex.getStateHash(),
      revisionAfter: ex.currentRevision,
      walRecords,
      generatedId,
      ...(opts.entropyFailure ? { entropyFailure: true } : {}),
    };
    steps.push(rec);
    return rec;
  }

  const env = (partial: Partial<CommandEnvelope> & { type: string }): CommandEnvelope => ({
    commandId: `td050-${String(steps.length + 1).padStart(3, '0')}`,
    actor: 'owner', baseRevision: ex.currentRevision, params: {}, ...partial,
  });

  // (a) default ID: no entityId at all.
  const s1 = env({ type: 'entity.create', params: { name: 'Auto One', tags: ['auto'] } });
  const r1 = await step('command', 'default-id: missing entityId injects UUID', s1, { status: 'committed' });
  const gen1 = r1.generatedId!;
  expect(gen1 !== null, 's1 must capture a generated id');
  const revAfterS1 = ex.currentRevision;
  const hashAfterS1 = ex.getStateHash();

  // (e) idempotent resubmit of the exact original envelope.
  const r2 = await step('command', 'idempotent: exact resubmit returns recorded result', structuredClone(s1), { status: 'committed' });
  expect(ex.currentRevision === revAfterS1 && ex.getStateHash() === hashAfterS1, 'idempotent resubmit changed state');
  expect(r2.walRecords.length === 0, 'idempotent resubmit appended a WAL record');

  // Same commandId, params now carrying the injected id explicitly:
  // fingerprint is over ORIGINAL params, so this is key reuse.
  await step('command', 'idempotent: same commandId with explicit injected id is key reuse', {
    ...structuredClone(s1), params: { entityId: gen1, name: 'Auto One', tags: ['auto'] },
  }, { status: 'rejected', code: ERR.IDEMPOTENCY_KEY_REUSE });

  // (d) explicit create colliding with the generated id.
  await step('command', 'duplicate: explicit id equal to generated id', env({
    type: 'entity.create', params: { entityId: gen1, name: 'Impostor' },
  }), { status: 'rejected', code: ERR.ENTITY_EXISTS });

  // (c) explicit ID normal path.
  await step('command', 'explicit-id: normal create', env({
    type: 'entity.create', params: { entityId: 'explicit-1', name: 'Explicit', components: { Transform: { position: { x: 7, y: 0, z: 7 } } } },
  }), { status: 'committed' });

  // (d) duplicate explicit ID.
  await step('command', 'duplicate: explicit id twice', env({
    type: 'entity.create', params: { entityId: 'explicit-1', name: 'Explicit Again' },
  }), { status: 'rejected', code: ERR.ENTITY_EXISTS });

  // (g) non-string entityId kinds all inject (typeof !== 'string').
  await step('command', 'non-string: numeric entityId injects', env({
    type: 'entity.create', params: { entityId: 42, name: 'Numeric Id' },
  }), { status: 'committed' });
  await step('command', 'non-string: null entityId injects', env({
    type: 'entity.create', params: { entityId: null, name: 'Null Id' },
  }), { status: 'committed' });
  await step('command', 'non-string: boolean entityId injects', env({
    type: 'entity.create', params: { entityId: true, name: 'Bool Id' },
  }), { status: 'committed' });
  await step('command', 'non-string: object entityId injects', env({
    type: 'entity.create', params: { entityId: { x: 1 }, name: 'Object Id' },
  }), { status: 'committed' });

  // Empty string IS a string: no injection, named validation rejection.
  const rEmpty = await step('command', 'empty-string entityId rejects without injection', env({
    type: 'entity.create', params: { entityId: '', name: 'Empty' },
  }), { status: 'rejected', code: ERR.VALIDATION });
  expect(rEmpty.generatedId === null, 'empty string must not inject');

  // Default ID with components + parent (footprint sees injected id + parent).
  await step('command', 'default-id: with parent and components', env({
    type: 'entity.create',
    params: { name: 'Auto Child', parentId: 'hero', components: { Transform: { position: { x: 0, y: 1, z: 0 } } } },
  }), { status: 'committed' });

  // Transaction carrying a default-ID create.
  const txEnv: TransactionEnvelope = {
    transactionId: 'td050-tx-1', actor: 'owner', baseRevision: ex.currentRevision,
    commands: [
      { commandId: 'td050-tx-1-a', type: 'entity.create', params: { name: 'Tx Auto' } },
      { commandId: 'td050-tx-1-b', type: 'scene.setSetting', params: { key: 'td050.tx', value: 1 } },
    ],
  };
  const rTx = await step('transaction', 'transaction: default-id create inside tx', txEnv, { status: 'committed' });
  expect(rTx.generatedId !== null, 'tx step must capture a generated id');
  const revAfterTx = ex.currentRevision;
  const rTx2 = await step('transaction', 'transaction: exact replay is idempotent', structuredClone(txEnv), { status: 'committed' });
  expect(ex.currentRevision === revAfterTx, 'tx replay changed revision');
  expect(rTx2.walRecords.length === 0, 'tx replay appended a WAL record');

  // TD-050(2) entropy fail-closed (#51): no secure random source ->
  // transient PERSISTENCE_FAULT, zero WAL, no ledger entry; the same
  // commandId/transactionId commits once entropy returns. Rust parity:
  // td050_uuid_failure_fail_closed_transient /
  // td050_transaction_entropy_failure_fail_closed /
  // td050_nonstring_id_entropy_failure_fail_closed.
  const hashBeforeEntropy = ex.getStateHash();
  const revBeforeEntropy = ex.currentRevision;
  const entEnv = env({ type: 'entity.create', params: { name: 'Entropy Auto' } });
  const rEnt = await step('command', 'entropy-failure: default-id create fails closed', structuredClone(entEnv),
    { status: 'rejected', code: ERR.PERSISTENCE_FAULT }, { entropyFailure: true });
  expect(rEnt.walRecords.length === 0, 'entropy rejection appended a WAL record');
  expect(ex.currentRevision === revBeforeEntropy && ex.getStateHash() === hashBeforeEntropy,
    'entropy rejection changed revision/state');
  const rEntRetry = await step('command', 'entropy-failure: same commandId retries after entropy returns', structuredClone(entEnv),
    { status: 'committed' });
  expect(rEntRetry.generatedId !== null, 'entropy retry must capture a generated id');

  const entTx: TransactionEnvelope = {
    transactionId: 'td050-tx-entropy', actor: 'owner', baseRevision: ex.currentRevision,
    commands: [
      { commandId: 'td050-tx-entropy-a', type: 'entity.create', params: { name: 'Tx Entropy' } },
      { commandId: 'td050-tx-entropy-b', type: 'scene.setSetting', params: { key: 'td050.entropy', value: 1 } },
    ],
  };
  const hashBeforeEntTx = ex.getStateHash();
  const rEntTx = await step('transaction', 'entropy-failure: transaction default-id fails closed', structuredClone(entTx),
    { status: 'rejected', code: ERR.PERSISTENCE_FAULT }, { entropyFailure: true });
  expect(rEntTx.walRecords.length === 0, 'entropy tx rejection appended a WAL record');
  expect(ex.getStateHash() === hashBeforeEntTx, 'entropy tx rejection changed state');
  const rEntTxRetry = await step('transaction', 'entropy-failure: same transactionId retries after entropy returns', structuredClone(entTx),
    { status: 'committed' });
  expect(rEntTxRetry.generatedId !== null, 'entropy tx retry must capture a generated id');

  const entNonString = env({ type: 'entity.create', params: { entityId: 123, name: 'Entropy Numeric Id' } });
  const rEntNs = await step('command', 'entropy-failure: non-string entityId injection fails closed', structuredClone(entNonString),
    { status: 'rejected', code: ERR.PERSISTENCE_FAULT }, { entropyFailure: true });
  expect(rEntNs.walRecords.length === 0, 'entropy non-string rejection appended a WAL record');
  const rEntNsRetry = await step('command', 'entropy-failure: non-string entityId retries after entropy returns', structuredClone(entNonString),
    { status: 'committed' });
  expect(rEntNsRetry.generatedId !== null, 'entropy non-string retry must capture a generated id');

  return { steps, executor: ex, generatedIds };
}

// ---- Float vectors (TD-050(1)) --------------------------------------------------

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

interface FloatVector {
  name: string;
  inputJson: string;
  canonical: string;
  sha256: string;
  /** f64 bits of the TS-parsed value; absent when the parse overflows to ±Infinity. */
  bits?: string;
  overflow?: boolean;
}

function floatVectors(): { accepted: FloatVector[]; rejected: { name: string; inputJson: string }[] } {
  const acceptedTexts: [string, string][] = [
    ['int.zero', '0'], ['int.negZero', '-0'], ['int.one', '1'], ['int.negOne', '-1'],
    ['int.maxSafe', '9007199254740991'], ['int.twoPow53', '9007199254740992'],
    ['int.beyondSafe', '9007199254740993'], ['int.negBeyondSafe', '-9007199254740993'],
    ['int.huge', '123456789012345678901234567890'],
    ['int.fixed1e20', '100000000000000000000'], ['int.fixedBelow1e21', '999999999999999900000'],
    ['float.tenth', '0.1'], ['float.twoTenths', '0.2'], ['float.sum', '0.30000000000000004'],
    ['float.pi', '3.141592653589793'], ['float.oneHalf', '1.5'], ['float.negOneHalf', '-1.5'],
    ['float.quarter', '0.25'], ['float.mixed', '123.456'], ['float.longTail', '123456789.123456789'],
    ['exp.small1e-6', '1e-6'], ['exp.fixed1e-6', '0.000001'], ['exp.small1e-7', '1e-7'],
    ['exp.fixed1e-7', '0.0000001'], ['exp.big1e20', '1e20'], ['exp.big1e21', '1e21'],
    ['exp.big15e21', '1.5e21'], ['exp.e100', '1e100'], ['exp.e-100', '1e-100'],
    ['exp.upperE', '1E5'], ['exp.plusSign', '1e+5'], ['exp.upperENeg', '1.5E-7'],
    ['exp.leadingZeros', '1e005'], ['exp.zeroExp', '0e999'], ['exp.negZeroExp', '-0e999'],
    ['exp.fracExp', '0.1e1'], ['exp.intExpNeg', '10e-1'],
    ['sub.min', '5e-324'], ['sub.belowHalf', '2.4e-324'], ['sub.aboveHalf', '2.5e-324'],
    ['sub.roundUp', '4.9e-324'], ['sub.e-323', '1e-323'], ['sub.15e-323', '1.5e-323'],
    ['sub.e-320', '1e-320'], ['sub.e-310', '1e-310'],
    ['sub.maxSubnormal', '2.2250738585072009e-308'], ['sub.minNormal', '2.2250738585072014e-308'],
    ['max.finite', '1.7976931348623157e308'],
    ['overflow.e309', '1e309'], ['overflow.negE309', '-1e309'],
    ['overflow.e999', '1e999'], ['overflow.negE999', '-1e999'],
    ['underflow.e-999', '1e-999'], ['underflow.negE-999', '-1e-999'],
    ['round.tieEvenDown', '4503599627370496.5'], ['round.tieEvenUp', '4503599627370497.5'],
    ['round.belowHalf', '0.49999999999999994'], ['round.aboveHalf', '0.5000000000000001'],
    ['round.onePlusEps', '1.0000000000000002'],
    // TD-050(1) original serde_json 1-ulp failure samples (regression anchors).
    ['regression.serdeUlp1', '1.5e-300'], ['regression.serdeUlp2', '999999999999999900000'],
    ['regression.serdeUlp3', '1.4999999999999998e-300'],
  ];
  const accepted: FloatVector[] = acceptedTexts.map(([name, inputJson]) => {
    const parsed = JSON.parse(inputJson) as number;
    const canonical = canonicalStringify(parsed);
    const v: FloatVector = { name, inputJson, canonical, sha256: sha256Hex(canonical) };
    if (Number.isFinite(parsed)) v.bits = bitsOf(parsed);
    else v.overflow = true;
    return v;
  });
  const rejectedTexts: [string, string][] = [
    ['reject.nanLiteral', 'NaN'], ['reject.infLiteral', 'Infinity'], ['reject.negInfLiteral', '-Infinity'],
    ['reject.plusSign', '+1'], ['reject.leadingDot', '.5'], ['reject.trailingDot', '1.'],
    ['reject.leadingZero', '01'], ['reject.emptyExp', '1e'], ['reject.expSignOnly', '1e+'],
    ['reject.hex', '0x10'], ['reject.underscore', '1_000'], ['reject.doubleMinus', '--1'],
    ['reject.doubleDot', '1..2'], ['reject.empty', ''], ['reject.minusOnly', '-'],
    ['reject.trailingJunk', '1e999x'],
  ];
  const rejected = rejectedTexts.map(([name, inputJson]) => {
    let threw = false;
    try { JSON.parse(inputJson); } catch { threw = true; }
    if (!threw) throw new Error(`td050: TS JSON.parse unexpectedly accepted ${name} (${inputJson})`);
    return { name, inputJson };
  });
  return { accepted, rejected };
}

interface FloatBitsVector { name: string; inputBits: string; canonical: string; sha256: string }

function floatBitsVectors(): FloatBitsVector[] {
  const bits: [string, string][] = [
    ['bits.posZero', '0x0000000000000000'], ['bits.negZero', '0x8000000000000000'],
    ['bits.one', '0x3ff0000000000000'], ['bits.tenth', bitsOf(0.1)],
    ['bits.third', bitsOf(1 / 3)], ['bits.pi', bitsOf(Math.PI)],
    ['bits.minSubnormal', '0x0000000000000001'], ['bits.subnormal2', '0x0000000000000002'],
    ['bits.maxSubnormal', '0x000fffffffffffff'], ['bits.minNormal', '0x0010000000000000'],
    ['bits.maxFinite', '0x7fefffffffffffff'],
    ['bits.nan', '0x7ff8000000000000'], ['bits.nanPayload', '0x7ff0000000000001'],
    ['bits.snan', '0x7ff4000000000000'], ['bits.negNan', '0xfff8000000000000'],
    ['bits.posInf', '0x7ff0000000000000'], ['bits.negInf', '0xfff0000000000000'],
    // Exact-midpoint shortest-digits ties (JS picks even last digit).
    ['bits.tie1', bitsOf(2053524661556322.25)], ['bits.tie2', bitsOf(971845477362647.25)],
    ['bits.below1e21', bitsOf(999999999999999900000)], ['bits.big1e21', bitsOf(1e21)],
    ['bits.small1e-6', bitsOf(0.000001)], ['bits.small1e-7', bitsOf(1e-7)],
  ];
  return bits.map(([name, inputBits]) => {
    const canonical = canonicalStringify(fromBits(inputBits));
    return { name, inputBits, canonical, sha256: sha256Hex(canonical) };
  });
}

// ---- Lone-surrogate vectors (TD-050(4)) -----------------------------------------

interface SurrogateVector { name: string; inputJson: string; canonical: string; sha256: string }

function surrogateVectors(): SurrogateVector[] {
  const cases: [string, string][] = [
    ['surr.loneHigh', '{"s":"\\ud800"}'],
    ['surr.loneLow', '{"s":"\\udc00"}'],
    ['surr.midString', '{"s":"a\\ud800b"}'],
    ['surr.doubleHigh', '{"s":"\\ud800\\ud800"}'],
    ['surr.reversedPair', '{"s":"\\udc00\\ud800"}'],
    ['surr.highThenChar', '{"s":"\\ud83dx"}'],
    ['surr.inArray', '["\\ud800"]'],
    ['surr.asKey', '{"\\ud800":1}'],
    ['surr.validPair', '{"s":"\\ud83d\\ude00"}'],
    ['surr.nested', '{"a":{"b":["x\\udfffy"]}}'],
  ];
  return cases.map(([name, inputJson]) => {
    const canonical = canonicalStringify(JSON.parse(inputJson) as unknown);
    return { name, inputJson, canonical, sha256: sha256Hex(canonical) };
  });
}

/** A TS-encoded WAL frame whose record carries a lone-surrogate string. */
function walSurrogateVector(): { frameHex: string; recordHash: string; payloadText: string } {
  const record = {
    kind: 'decision', commandId: 'td050-surr-1', actor: 'owner', type: 'entity.create',
    fingerprint: 'f'.repeat(64), status: 'rejected', code: 'VALIDATION_ERROR',
    message: 'lone surrogate \ud800 in message', baseRevision: 0, permissionEpoch: 0,
  };
  const recordHash = computeRecordHash(GENESIS_HASH, 1, record as never);
  const frame = { logSeq: 1, prevHash: GENESIS_HASH, recordHash, record };
  const bytes = encodeFrame(frame as never);
  const payloadText = JSON.stringify(frame);
  if (!payloadText.includes('\\ud800')) throw new Error('td050: frame payload lost the lone surrogate escape');
  // Sanity: CRC in the frame matches the payload (Rust must reach the JSON
  // parse stage and fail closed there, not on CRC).
  const payload = Buffer.from(payloadText, 'utf8');
  if (bytes.readUInt32LE(4 + payload.length) !== crc32(payload)) throw new Error('td050: frame crc mismatch');
  return { frameHex: bytes.toString('hex'), recordHash, payloadText };
}

// ---- Package assembly -------------------------------------------------------------

interface Td050Package {
  initialScene: SceneData;
  vectors: Record<string, unknown>;
  expected: Record<string, unknown>;
  generatedIds: string[];
}

async function buildPackage(): Promise<Td050Package> {
  const initialScene = buildInitialScene();
  const { steps, executor: ex, generatedIds } = await runSuite(initialScene);
  const floats = floatVectors();
  const vectors = {
    suite: 'td050',
    protocolVersion: 1,
    actors: INITIAL_GRANTS,
    steps,
    floatVectors: floats.accepted,
    floatRejectedVectors: floats.rejected,
    floatBitsVectors: floatBitsVectors(),
    surrogateVectors: surrogateVectors(),
    walSurrogateVector: walSurrogateVector(),
  };
  const expected = {
    suite: 'td050',
    initialStateHash: stateHash(initialScene),
    finalStateHash: ex.getStateHash(),
    finalRevision: ex.currentRevision,
    stepCount: steps.length,
    generatedIds,
    entityIds: Object.keys(ex.getState().entities).sort(),
    entropyFailureStepCount: steps.filter((s) => s.entropyFailure).length,
    floatVectorCount: floats.accepted.length,
    floatRejectedCount: floats.rejected.length,
  };
  return { initialScene, vectors, expected, generatedIds };
}

/** Hashes that embed generated ids (state hashes), in encounter order. */
function embeddedHashes(pkg: Td050Package): string[] {
  const out: string[] = [];
  const push = (h: unknown): void => {
    if (typeof h === 'string' && /^[0-9a-f]{64}$/.test(h) && !out.includes(h)) out.push(h);
  };
  const collectFingerprints = (v: unknown): void => {
    if (Array.isArray(v)) { v.forEach(collectFingerprints); return; }
    if (v !== null && typeof v === 'object') {
      for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
        if (k === 'fingerprint') push(val);
        else collectFingerprints(val);
      }
    }
  };
  for (const s of pkg.vectors['steps'] as StepRecord[]) {
    push(s.resultingStateHash);
    for (const rec of s.walRecords as Record<string, unknown>[]) {
      push(rec['resultingStateHash']);
      // Fingerprints of envelopes whose params carry a generated id
      // (key-reuse / duplicate steps) embed that id.
      collectFingerprints(rec);
    }
  }
  push((pkg.expected as { finalStateHash?: string }).finalStateHash);
  return out;
}

/**
 * Replace generated ids and the state hashes derived from them with
 * order-stable placeholders, so two runs (fresh random UUIDs) compare
 * equal iff their semantics match.
 */
function normalized(pkg: Td050Package): string {
  // Object-level substitution (keys included) so canonical key sorting
  // and id-sorted arrays become run-independent.
  const idMap = new Map(pkg.generatedIds.map((id, i) => [id, `GENID-${i + 1}`]));
  const hashMap = new Map(embeddedHashes(pkg).map((h, i) => [h, `STATEHASH-${i + 1}`]));
  const sub = (s: string): string => {
    let out = s;
    for (const [k, v] of idMap) out = out.split(k).join(v);
    for (const [k, v] of hashMap) out = out.split(k).join(v);
    return out;
  };
  const walk = (v: unknown): unknown => {
    if (typeof v === 'string') return sub(v);
    if (Array.isArray(v)) return v.map(walk);
    if (v !== null && typeof v === 'object') {
      const o: Record<string, unknown> = {};
      for (const [k, val] of Object.entries(v as Record<string, unknown>)) o[sub(k)] = walk(val);
      return o;
    }
    return v;
  };
  const norm = walk(structuredClone({
    initialScene: pkg.initialScene, vectors: pkg.vectors, expected: pkg.expected,
  })) as { expected: { entityIds: string[] } };
  norm.expected.entityIds = [...norm.expected.entityIds].sort();
  return canonicalStringify(norm);
}

function prettyCanonical(value: unknown): string {
  return JSON.stringify(JSON.parse(canonicalStringify(value)) as unknown, null, 2) + '\n';
}

async function main(): Promise<void> {
  const check = process.argv.includes('--check');
  const pkg = await buildPackage();
  const pkg2 = await buildPackage();
  if (normalized(pkg) !== normalized(pkg2)) {
    const a = normalized(pkg);
    const b = normalized(pkg2);
    let i = 0;
    while (i < Math.min(a.length, b.length) && a[i] === b[i]) i++;
    console.error(`td050 golden generate: SELF-CHECK FAILED (two runs differ modulo generated ids) at ${i}:`);
    console.error(`  run1: ...${a.slice(Math.max(0, i - 80), i + 120)}`);
    console.error(`  run2: ...${b.slice(Math.max(0, i - 80), i + 120)}`);
    process.exit(1);
  }
  if (check) {
    const names = ['initial-scene.json', 'vectors.json', 'expected.json'];
    for (const name of names) {
      if (!existsSync(join(OUT_DIR, name))) {
        console.error(`td050 golden --check: missing ${name}`);
        process.exit(1);
      }
    }
    const diskExpected = JSON.parse(readFileSync(join(OUT_DIR, 'expected.json'), 'utf8')) as Record<string, unknown>;
    const diskPkg: Td050Package = {
      initialScene: JSON.parse(readFileSync(join(OUT_DIR, 'initial-scene.json'), 'utf8')) as SceneData,
      vectors: JSON.parse(readFileSync(join(OUT_DIR, 'vectors.json'), 'utf8')) as Record<string, unknown>,
      expected: diskExpected,
      generatedIds: (diskExpected['generatedIds'] as string[] | undefined) ?? [],
    };
    if (normalized(diskPkg) !== normalized(pkg)) {
      console.error('td050 golden --check: on-disk package differs from regenerated package (modulo generated ids/hashes)');
      process.exit(1);
    }
    console.log(`td050 golden --check: PASS (${(pkg.vectors['steps'] as StepRecord[]).length} steps, ${(pkg.expected as { floatVectorCount: number }).floatVectorCount} float vectors)`);
    return;
  }
  mkdirSync(OUT_DIR, { recursive: true });
  let tsBaselineCommit = 'unknown';
  try {
    tsBaselineCommit = execSync('git rev-parse HEAD', { cwd: ROOT, encoding: 'utf8', timeout: 10000 }).trim();
  } catch { /* keep unknown */ }
  const manifest = {
    suite: 'td050',
    generator: 'native/tools/golden/generate-td050.mts',
    generatorVersion: '1.1.0',
    tsBaselineCommit,
    generatedAt: new Date().toISOString(),
    protocolVersion: 1,
    sceneFormatVersion: 2,
    stepCount: (pkg.vectors['steps'] as StepRecord[]).length,
    generatedIdCount: pkg.generatedIds.length,
    initialStateHash: (pkg.expected as { initialStateHash: string }).initialStateHash,
    finalStateHash: (pkg.expected as { finalStateHash: string }).finalStateHash,
    vectorsSha256: sha256Hex(canonicalStringify(pkg.vectors)),
    files: ['manifest.json', 'initial-scene.json', 'vectors.json', 'expected.json'],
    notes: 'Generated UUIDs are concrete per generation; --check compares modulo generated ids. The Rust comparator feeds expected.generatedIds into a deterministic UUID generator, and steps flagged entropyFailure run with a failing generator (TD-050(2) fail-closed, bridge #51).',
  };
  writeFileSync(join(OUT_DIR, 'initial-scene.json'), prettyCanonical(pkg.initialScene));
  writeFileSync(join(OUT_DIR, 'vectors.json'), prettyCanonical(pkg.vectors));
  writeFileSync(join(OUT_DIR, 'expected.json'), prettyCanonical(pkg.expected));
  writeFileSync(join(OUT_DIR, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n');
  console.log(
    `td050 golden generate: wrote ${OUT_DIR} (${manifest.stepCount} steps, ${pkg.generatedIds.length} generated ids, ` +
    `finalRevision ${(pkg.expected as { finalRevision: number }).finalRevision}; self-check PASS; baseline ${tsBaselineCommit.slice(0, 12)})`,
  );
}

main().catch((e: unknown) => {
  console.error(`td050 golden generate: FAILED: ${(e as Error).message}`);
  process.exit(1);
});
