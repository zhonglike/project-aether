// State deltas: diff / apply / invert over plain-JSON SceneData.
// Deltas are what the WAL persists, so recovery replays recorded deltas and
// never re-executes command logic (deterministic recovery, R22-9).

export type DeltaOp =
  | { op: 'set'; path: string[]; value: unknown }
  | { op: 'delete'; path: string[] };

export type Delta = DeltaOp[];

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== typeof b) return false;
  if (a === null || b === null || typeof a !== 'object') return false;
  if (Array.isArray(a) || Array.isArray(b)) {
    if (!Array.isArray(a) || !Array.isArray(b) || a.length !== b.length) return false;
    return a.every((v, i) => deepEqual(v, b[i]));
  }
  const ka = Object.keys(a as object);
  const kb = Object.keys(b as object);
  if (ka.length !== kb.length) return false;
  return ka.every((k) => deepEqual((a as Record<string, unknown>)[k], (b as Record<string, unknown>)[k]));
}

export { deepEqual };

/** Compute the delta turning `before` into `after`. */
export function diffStates(before: unknown, after: unknown, path: string[] = [], ops: DeltaOp[] = []): Delta {
  if (deepEqual(before, after)) return ops;
  if (isRecord(before) && isRecord(after)) {
    const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
    for (const k of keys) {
      if (!(k in after)) ops.push({ op: 'delete', path: [...path, k] });
      else if (!(k in before)) ops.push({ op: 'set', path: [...path, k], value: structuredClone(after[k]) });
      else diffStates(before[k], after[k], [...path, k], ops);
    }
    return ops;
  }
  ops.push({ op: 'set', path, value: structuredClone(after) });
  return ops;
}

export function getAtPath(root: unknown, path: string[]): unknown {
  let cur: unknown = root;
  for (const seg of path) {
    if (!isRecord(cur)) return undefined;
    cur = cur[seg];
  }
  return cur;
}

export function applyDelta<T>(state: T, delta: Delta): T {
  const root = structuredClone(state) as Record<string, unknown>;
  for (const op of delta) {
    if (op.path.length === 0) {
      if (op.op === 'set') return structuredClone(op.value) as T;
      continue;
    }
    let cur: Record<string, unknown> = root;
    for (let i = 0; i < op.path.length - 1; i++) {
      const seg = op.path[i]!;
      if (!isRecord(cur[seg])) cur[seg] = {};
      cur = cur[seg] as Record<string, unknown>;
    }
    const last = op.path[op.path.length - 1]!;
    if (op.op === 'set') cur[last] = structuredClone(op.value);
    else delete cur[last];
  }
  return root as T;
}

/** Inverse of `delta` relative to the state it was applied to. */
export function invertDelta(before: unknown, delta: Delta): Delta {
  const inverse: DeltaOp[] = [];
  for (let i = delta.length - 1; i >= 0; i--) {
    const op = delta[i]!;
    const original = getAtPath(before, op.path);
    if (op.op === 'set') {
      if (original === undefined) inverse.push({ op: 'delete', path: op.path });
      else inverse.push({ op: 'set', path: op.path, value: structuredClone(original) });
    } else {
      inverse.push({ op: 'set', path: op.path, value: structuredClone(original) });
    }
  }
  return inverse;
}

/** Apply a delta in place (recovery replay fast path; caller owns the state). */
export function applyDeltaInPlace(state: Record<string, unknown>, delta: Delta): void {
  for (const op of delta) {
    if (op.path.length === 0) continue;
    let cur: Record<string, unknown> = state;
    for (let i = 0; i < op.path.length - 1; i++) {
      const seg = op.path[i]!;
      if (!isRecord(cur[seg])) cur[seg] = {};
      cur = cur[seg] as Record<string, unknown>;
    }
    const last = op.path[op.path.length - 1]!;
    if (op.op === 'set') cur[last] = structuredClone(op.value);
    else delete cur[last];
  }
}
