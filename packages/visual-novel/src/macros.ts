// Macro expansion: named reusable line sequences with ${param}
// substitution. Expansion is a pure story->story transform run before
// validation and runtime, so the rest of the system never sees macro
// invocations. Nested macros are expanded recursively (depth-capped).
import type { VnLine, VnStory } from './model.js';

export interface MacroIssue {
  path: string;
  message: string;
}

const MAX_DEPTH = 8;

function subst(value: string, args: Record<string, string>): string {
  return value.replace(/\$\{([A-Za-z0-9_]+)\}/g, (_m, name: string) => args[name] ?? `\${${name}}`);
}

function substLine(line: VnLine, args: Record<string, string>): VnLine {
  const out: VnLine = { ...line };
  out.textKey = subst(line.textKey, args);
  if (line.text) out.text = subst(line.text, args);
  if (typeof line.speaker === 'string') out.speaker = subst(line.speaker, args);
  if (line.call) out.call = subst(line.call, args);
  if (line.effects) {
    out.effects = line.effects.map((e) => ({
      ...e,
      flag: subst(e.flag, args),
      value: typeof e.value === 'string' ? subst(e.value, args) : e.value,
    }));
  }
  return out;
}

function expandLines(lines: VnLine[], story: VnStory, path: string, issues: MacroIssue[], depth: number): VnLine[] {
  const out: VnLine[] = [];
  lines.forEach((line, i) => {
    if (!line.macro) {
      out.push(line);
      return;
    }
    const macro = story.macros?.[line.macro];
    if (!macro) {
      issues.push({ path: `${path}[${i}]`, message: `unknown macro "${line.macro}"` });
      return;
    }
    if (depth >= MAX_DEPTH) {
      issues.push({ path: `${path}[${i}]`, message: `macro expansion depth exceeded at "${line.macro}"` });
      return;
    }
    const args = line.args ?? {};
    for (const p of macro.params) {
      if (!(p in args)) issues.push({ path: `${path}[${i}]`, message: `macro "${line.macro}" missing arg "${p}"` });
    }
    const expanded = macro.lines.map((l) => substLine(structuredClone(l), args));
    out.push(...expandLines(expanded, story, `${path}[${i}]`, issues, depth + 1));
  });
  return out;
}

/** Expand all macro invocations. Returns a new story (input untouched)
 *  plus located issues for unknown macros / missing args / cycles. */
export function expandMacros(story: VnStory): { story: VnStory; issues: MacroIssue[] } {
  const issues: MacroIssue[] = [];
  if (!story.macros || Object.keys(story.macros).length === 0) {
    // Still check for invocations referencing missing macros.
    story.scenes.forEach((sc, si) => {
      sc.lines.forEach((l, li) => {
        if (l.macro) issues.push({ path: `scenes[${si}].lines[${li}]`, message: `unknown macro "${l.macro}"` });
      });
    });
    return { story, issues };
  }
  const next: VnStory = {
    ...story,
    scenes: story.scenes.map((sc, si) => ({
      ...sc,
      lines: expandLines(sc.lines, story, `scenes[${si}].lines`, issues, 0),
    })),
  };
  return { story: next, issues };
}
