// Flag store + condition evaluation for the VN runtime.
//
// One truth table, shared in spirit with M14 scripting comparisons:
// - numeric comparisons coerce both sides to numbers; a non-numeric side
//   makes gt/gte/lt/lte false (never throws, never NaN-true).
// - eq/ne compare with strict type awareness: 1 !== "1", true !== 1.
// - truthy: flag set and not (false | 0 | ""). unset flag is falsy.
// - set/unset test presence in the store.

import type { VnCondition, VnFlagEffect, VnFlagValue } from './model.js';

export type FlagStore = Map<string, VnFlagValue>;

export function evalCondition(cond: VnCondition, flags: FlagStore): boolean {
  if ('all' in cond) return cond.all.every((c) => evalCondition(c, flags));
  if ('any' in cond) return cond.any.some((c) => evalCondition(c, flags));
  if ('not' in cond) return !evalCondition(cond.not, flags);
  const present = flags.has(cond.flag);
  const current = flags.get(cond.flag);
  switch (cond.op) {
    case 'set': return present;
    case 'unset': return !present;
    case 'truthy': return present && current !== false && current !== 0 && current !== '';
    case 'falsy': return !present || current === false || current === 0 || current === '';
    case 'eq': return present && current === cond.value;
    case 'ne': return !present || current !== cond.value;
    case 'gt': case 'gte': case 'lt': case 'lte': {
      if (!present) return false;
      const a = Number(current);
      const b = Number(cond.value);
      if (!Number.isFinite(a) || !Number.isFinite(b)) return false;
      if (cond.op === 'gt') return a > b;
      if (cond.op === 'gte') return a >= b;
      if (cond.op === 'lt') return a < b;
      return a <= b;
    }
  }
}

export function applyEffects(effects: VnFlagEffect[] | undefined, flags: FlagStore): void {
  if (!effects) return;
  for (const e of effects) {
    if (e.op === 'set') {
      flags.set(e.flag, e.value);
    } else {
      const cur = Number(flags.get(e.flag) ?? 0);
      const delta = Number(e.value);
      flags.set(e.flag, (Number.isFinite(cur) ? cur : 0) + (Number.isFinite(delta) ? delta : 0));
    }
  }
}

export function flagsToObject(flags: FlagStore): Record<string, VnFlagValue> {
  const out: Record<string, VnFlagValue> = {};
  for (const k of [...flags.keys()].sort()) out[k] = flags.get(k)!;
  return out;
}

export function flagsFromObject(obj: Record<string, VnFlagValue> | undefined): FlagStore {
  const flags: FlagStore = new Map();
  if (!obj || typeof obj !== 'object') return flags;
  for (const [k, v] of Object.entries(obj)) {
    if (typeof v === 'number' || typeof v === 'string' || typeof v === 'boolean') flags.set(k, v);
  }
  return flags;
}
