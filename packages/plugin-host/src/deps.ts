// M27 dependency resolution: deterministic topological order with cycle
// and version-conflict detection. Missing/conflicting dependencies block
// activation with explicit reasons (safe degradation) — never a crash,
// never a silent partial activation.
import { satisfiesRange, type PluginManifest } from '@aether/plugin-sdk';

export interface DependencyProblem {
  pluginId: string;
  kind: 'missing' | 'conflict' | 'cycle';
  detail: string;
}

export interface DependencyResolution {
  /** Deterministic activation order (dependencies first). Empty when problems block the target. */
  order: string[];
  problems: DependencyProblem[];
}

/**
 * Resolve the activation order for `targetId` given installed manifests.
 * Optional dependencies only join the order when installed and satisfying;
 * unsatisfied optional deps are reported as problems of kind 'missing'
 * only when `reportOptional` is set (they never block).
 */
export function resolveDependencies(
  targetId: string,
  installed: Map<string, PluginManifest>,
): DependencyResolution {
  const problems: DependencyProblem[] = [];
  const order: string[] = [];
  const state = new Map<string, 'visiting' | 'done'>();
  const stack: string[] = [];

  const visit = (id: string, required: boolean): boolean => {
    const manifest = installed.get(id);
    if (!manifest) {
      if (required) problems.push({ pluginId: id, kind: 'missing', detail: `dependency ${id} is not installed` });
      return !required;
    }
    const st = state.get(id);
    if (st === 'done') return true;
    if (st === 'visiting') {
      const cycle = [...stack.slice(stack.indexOf(id)), id].join(' -> ');
      problems.push({ pluginId: id, kind: 'cycle', detail: `dependency cycle: ${cycle}` });
      return false;
    }
    state.set(id, 'visiting');
    stack.push(id);
    let ok = true;
    const deps = Object.entries(manifest.dependencies ?? {}).sort(([a], [b]) => a.localeCompare(b));
    for (const [depId, range] of deps) {
      const depManifest = installed.get(depId);
      if (depManifest && !satisfiesRange(depManifest.version, range)) {
        problems.push({
          pluginId: depId, kind: 'conflict',
          detail: `${id} requires ${depId}@${range}, installed is ${depManifest.version}`,
        });
        ok = false;
        continue;
      }
      if (!visit(depId, true)) ok = false;
    }
    const optional = Object.entries(manifest.optionalDependencies ?? {}).sort(([a], [b]) => a.localeCompare(b));
    for (const [depId, range] of optional) {
      const depManifest = installed.get(depId);
      if (depManifest && satisfiesRange(depManifest.version, range)) visit(depId, false);
    }
    stack.pop();
    state.set(id, 'done');
    if (ok) order.push(id);
    return ok;
  };

  const ok = visit(targetId, true);
  return { order: ok ? order : [], problems };
}
