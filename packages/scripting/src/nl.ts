// M14 NL -> Graph adapter interface (PARTIALLY VERIFIED: no real LLM
// credentials in this phase). Generated graphs are UNTRUSTED input: they go
// through parseGraph + compileGraph (structure, types, permissions, budget)
// before they can be saved or executed. The deterministic generator below
// is a TEST FIXTURE for pipeline verification only — it is not natural
// language generation and must never be presented as NL evidence.

import { emptyGraph, parseGraph, type GraphDocument, type GraphDiagnostic } from './graph.js';
import { compileGraph, type ExecutionPlan } from './compiler.js';

export interface GraphGenerator {
  readonly name: string;
  /** True only for a real LLM-backed generator with owner credentials. */
  readonly realGeneration: boolean;
  generate(prompt: string): Promise<unknown>;
}

export interface GeneratedGraphResult {
  graph: GraphDocument | null;
  plan: ExecutionPlan | null;
  diagnostics: GraphDiagnostic[];
  generator: string;
  realGeneration: boolean;
}

/** Full untrusted-input pipeline for generated graphs. */
export async function generateGraphChecked(
  generator: GraphGenerator,
  prompt: string,
  graphs: Record<string, GraphDocument> = {},
): Promise<GeneratedGraphResult> {
  const raw = await generator.generate(prompt);
  const parsed = parseGraph(raw);
  if (!parsed.graph) {
    return { graph: null, plan: null, diagnostics: parsed.diagnostics, generator: generator.name, realGeneration: generator.realGeneration };
  }
  const compiled = compileGraph(parsed.graph, { graphs });
  return {
    graph: parsed.graph, plan: compiled.plan,
    diagnostics: [...parsed.diagnostics, ...compiled.diagnostics],
    generator: generator.name, realGeneration: generator.realGeneration,
  };
}

/**
 * TEST FIXTURE generator: deterministic keyword rules producing a small
 * valid graph. Exists so the untrusted-input pipeline (parse/compile/
 * permissions) is exercised end to end. NOT natural-language generation.
 */
export class RuleFixtureGenerator implements GraphGenerator {
  readonly name = 'rule-fixture (test only)';
  readonly realGeneration = false;

  async generate(prompt: string): Promise<unknown> {
    const g = emptyGraph('generated-fixture', 'Generated (fixture)');
    g.permissions = ['ui.message'];
    const lower = prompt.toLowerCase();
    const message = lower.includes('door') ? 'The door opens.' : 'Hello from the fixture generator.';
    g.nodes = [
      { id: 'n-start', type: 'event.onStart', x: 40, y: 40, params: {} },
      { id: 'n-msg', type: 'ui.showMessage', x: 280, y: 40, params: { text: message } },
    ];
    g.edges = [{ id: 'e1', from: { node: 'n-start', port: 'out' }, to: { node: 'n-msg', port: 'in' } }];
    return g;
  }
}
