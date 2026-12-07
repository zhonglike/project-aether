// G3 skeletal-animation model (2.3.0): serializable Animator component
// data, state-machine definitions and their validation. Pure data +
// validation only — playback lives in @aether/animation (runtime) and
// @aether/renderer (Three.js mixer binding). Authoritative animation
// state changes go through the M0 commands in commands.ts
// (animation.setStateMachine / setState / setParameter / setPlayback);
// per-frame playback clocks are presentation state, never scene data.

export type AnimParamType = 'float' | 'bool' | 'trigger';

export interface AnimParameterDef {
  name: string;
  type: AnimParamType;
  /** float: number; bool/trigger: boolean (trigger default must be false). */
  default: number | boolean;
}

export type AnimConditionOp = '>' | '>=' | '<' | '<=' | '==' | '!=';

export interface AnimCondition {
  param: string;
  op: AnimConditionOp;
  value: number | boolean;
}

export interface AnimStateDef {
  name: string;
  /** Clip name inside the entity's model asset. */
  clip: string;
  loop?: boolean;
  /** Playback speed multiplier for this state (default 1, must be > 0). */
  speed?: number;
  /** Crossfade seconds when entering this state (default 0.15). */
  blendIn?: number;
}

export interface AnimTransitionDef {
  /** Source state name, or '*' for any state. */
  from: string;
  to: string;
  /** All conditions must hold (AND). Empty/absent = unconditional. */
  conditions?: AnimCondition[];
  /** Crossfade seconds (default: target state's blendIn). */
  duration?: number;
  /** Normalized state time (0..1) that must be reached before firing. */
  exitTime?: number;
}

export interface AnimStateMachineDef {
  initialState: string;
  parameters: AnimParameterDef[];
  states: AnimStateDef[];
  transitions: AnimTransitionDef[];
}

/** Clip metadata the runtime/renderer need (from glTF inspection). */
export interface AnimClipInfo {
  name: string;
  duration: number;
  /** Root-joint translation track for root-motion extraction. */
  rootTrack?: { times: number[]; positions: number[] };
}

const OPS: AnimConditionOp[] = ['>', '>=', '<', '<=', '==', '!='];

function isObj(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

function finiteNum(v: unknown): v is number {
  return typeof v === 'number' && Number.isFinite(v);
}

/**
 * Validate a state-machine definition. Returns human-readable errors
 * (empty = valid). When `clips` is provided, state clip references are
 * checked against the asset's actual clips. Never guesses: malformed
 * input is rejected with the concrete defect named.
 */
export function validateStateMachine(def: unknown, clips?: AnimClipInfo[]): string[] {
  const errors: string[] = [];
  if (!isObj(def)) return ['stateMachine must be an object'];
  const initial = def['initialState'];
  if (typeof initial !== 'string' || initial.length === 0) errors.push('stateMachine.initialState must be a non-empty string');

  const paramsRaw = def['parameters'];
  const params = new Map<string, AnimParameterDef>();
  if (!Array.isArray(paramsRaw)) errors.push('stateMachine.parameters must be an array');
  else {
    paramsRaw.forEach((p, i) => {
      if (!isObj(p)) { errors.push(`parameters[${i}] must be an object`); return; }
      const name = p['name'];
      const type = p['type'];
      if (typeof name !== 'string' || name.length === 0) { errors.push(`parameters[${i}].name must be a non-empty string`); return; }
      if (params.has(name)) { errors.push(`duplicate parameter '${name}'`); return; }
      if (type !== 'float' && type !== 'bool' && type !== 'trigger') { errors.push(`parameter '${name}' type must be float|bool|trigger`); return; }
      const dflt = p['default'];
      if (type === 'float' && !finiteNum(dflt)) errors.push(`parameter '${name}' default must be a finite number`);
      if (type === 'bool' && typeof dflt !== 'boolean') errors.push(`parameter '${name}' default must be a boolean`);
      if (type === 'trigger' && dflt !== false) errors.push(`trigger parameter '${name}' default must be false`);
      params.set(name, { name, type: type as AnimParamType, default: dflt as number | boolean });
    });
  }

  const statesRaw = def['states'];
  const states = new Map<string, AnimStateDef>();
  if (!Array.isArray(statesRaw) || statesRaw.length === 0) errors.push('stateMachine.states must be a non-empty array');
  else {
    statesRaw.forEach((s, i) => {
      if (!isObj(s)) { errors.push(`states[${i}] must be an object`); return; }
      const name = s['name'];
      const clip = s['clip'];
      if (typeof name !== 'string' || name.length === 0) { errors.push(`states[${i}].name must be a non-empty string`); return; }
      if (states.has(name)) { errors.push(`duplicate state '${name}'`); return; }
      if (typeof clip !== 'string' || clip.length === 0) { errors.push(`state '${name}' clip must be a non-empty string`); return; }
      if (s['loop'] !== undefined && typeof s['loop'] !== 'boolean') errors.push(`state '${name}' loop must be a boolean`);
      if (s['speed'] !== undefined && (!finiteNum(s['speed']) || (s['speed'] as number) <= 0)) errors.push(`state '${name}' speed must be a number > 0`);
      if (s['blendIn'] !== undefined && (!finiteNum(s['blendIn']) || (s['blendIn'] as number) < 0)) errors.push(`state '${name}' blendIn must be a number >= 0`);
      if (clips && !clips.some((c) => c.name === clip)) errors.push(`state '${name}' references clip '${clip}' which the asset does not contain`);
      states.set(name, { name, clip });
    });
  }
  if (typeof initial === 'string' && states.size > 0 && !states.has(initial)) {
    errors.push(`initialState '${initial}' is not a defined state`);
  }

  const transRaw = def['transitions'];
  if (!Array.isArray(transRaw)) errors.push('stateMachine.transitions must be an array');
  else {
    transRaw.forEach((t, i) => {
      if (!isObj(t)) { errors.push(`transitions[${i}] must be an object`); return; }
      const from = t['from'];
      const to = t['to'];
      if (typeof from !== 'string' || (from !== '*' && !states.has(from))) errors.push(`transitions[${i}].from '${String(from)}' is not a defined state (or '*')`);
      if (typeof to !== 'string' || !states.has(to)) errors.push(`transitions[${i}].to '${String(to)}' is not a defined state`);
      if (t['duration'] !== undefined && (!finiteNum(t['duration']) || (t['duration'] as number) < 0)) errors.push(`transitions[${i}].duration must be a number >= 0`);
      if (t['exitTime'] !== undefined && (!finiteNum(t['exitTime']) || (t['exitTime'] as number) < 0 || (t['exitTime'] as number) > 1)) errors.push(`transitions[${i}].exitTime must be within [0, 1]`);
      const conds = t['conditions'];
      if (conds !== undefined) {
        if (!Array.isArray(conds)) { errors.push(`transitions[${i}].conditions must be an array`); return; }
        conds.forEach((c, j) => {
          if (!isObj(c)) { errors.push(`transitions[${i}].conditions[${j}] must be an object`); return; }
          const param = c['param'];
          const op = c['op'];
          const value = c['value'];
          if (typeof param !== 'string' || !params.has(param)) { errors.push(`transitions[${i}].conditions[${j}] references unknown parameter '${String(param)}'`); return; }
          if (typeof op !== 'string' || !OPS.includes(op as AnimConditionOp)) { errors.push(`transitions[${i}].conditions[${j}].op must be one of ${OPS.join(' ')}`); return; }
          const pdef = params.get(param)!;
          if (pdef.type === 'float' && !finiteNum(value)) errors.push(`transitions[${i}].conditions[${j}] value must be a finite number for float parameter '${param}'`);
          if (pdef.type !== 'float') {
            if (typeof value !== 'boolean') errors.push(`transitions[${i}].conditions[${j}] value must be a boolean for ${pdef.type} parameter '${param}'`);
            if (op !== '==' && op !== '!=') errors.push(`transitions[${i}].conditions[${j}] op '${op}' is invalid for ${pdef.type} parameter '${param}' (use == or !=)`);
          }
        });
      }
    });
  }
  return errors;
}

/** Fill defaults; input must already validate. */
export function normalizeStateMachine(def: AnimStateMachineDef): AnimStateMachineDef {
  return {
    initialState: def.initialState,
    parameters: def.parameters.map((p) => ({ ...p })),
    states: def.states.map((s) => ({ loop: true, speed: 1, blendIn: 0.15, ...s })),
    transitions: def.transitions.map((t) => ({ conditions: [], ...t })),
  };
}

/** Default parameter values from a definition. */
export function defaultAnimParameters(def: AnimStateMachineDef): Record<string, number | boolean> {
  const out: Record<string, number | boolean> = {};
  for (const p of def.parameters) out[p.name] = p.default;
  return out;
}

/** Evaluate one condition against a parameter value. */
export function evalAnimCondition(cond: AnimCondition, value: number | boolean | undefined): boolean {
  if (value === undefined) return false;
  switch (cond.op) {
    case '>': return typeof value === 'number' && typeof cond.value === 'number' && value > cond.value;
    case '>=': return typeof value === 'number' && typeof cond.value === 'number' && value >= cond.value;
    case '<': return typeof value === 'number' && typeof cond.value === 'number' && value < cond.value;
    case '<=': return typeof value === 'number' && typeof cond.value === 'number' && value <= cond.value;
    case '==': return value === cond.value;
    case '!=': return value !== cond.value;
  }
}

/**
 * Validate an Animator component payload (used by M0 commands). A null
 * stateMachine means direct-clip playback (`clip` field).
 */
export function validateAnimatorComponent(data: Record<string, unknown>, clips?: AnimClipInfo[]): string[] {
  const errors: string[] = [];
  const sm = data['stateMachine'];
  if (sm !== null && sm !== undefined) errors.push(...validateStateMachine(sm, clips));
  const clip = data['clip'];
  if (clip !== undefined && clip !== '' && typeof clip !== 'string') errors.push('Animator.clip must be a string');
  if (typeof clip === 'string' && clip !== '' && clips && !clips.some((c) => c.name === clip)) {
    errors.push(`Animator.clip '${clip}' is not a clip of the asset`);
  }
  const params = data['parameters'];
  if (params !== undefined && !isObj(params)) errors.push('Animator.parameters must be an object');
  if (isObj(params)) {
    for (const [k, v] of Object.entries(params)) {
      if (typeof v !== 'number' && typeof v !== 'boolean') errors.push(`Animator.parameters.${k} must be a number or boolean`);
      if (typeof v === 'number' && !Number.isFinite(v)) errors.push(`Animator.parameters.${k} must be finite`);
    }
  }
  if (data['playing'] !== undefined && typeof data['playing'] !== 'boolean') errors.push('Animator.playing must be a boolean');
  if (data['speed'] !== undefined && (!finiteNum(data['speed']) || (data['speed'] as number) < 0)) errors.push('Animator.speed must be a number >= 0');
  if (data['rootMotion'] !== undefined && typeof data['rootMotion'] !== 'boolean') errors.push('Animator.rootMotion must be a boolean');
  const cs = data['currentState'];
  if (cs !== undefined && typeof cs !== 'string') errors.push('Animator.currentState must be a string');
  if (typeof cs === 'string' && cs !== '' && isObj(sm)) {
    const states = (sm['states'] as { name?: unknown }[] | undefined) ?? [];
    if (!states.some((s) => s.name === cs)) errors.push(`Animator.currentState '${cs}' is not a state of the state machine`);
  }
  return errors;
}
