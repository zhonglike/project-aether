// Tiny in-editor bus connecting ScriptPanel, PreviewPanel and App.
// Carries hot-reload requests (draft or saved graphs) and error->node
// navigation. No scene writes flow through here: graph saves still go
// through the M0 command pipeline; the bus only asks the preview Worker
// to hot-swap its sandbox copy.

type HotReloadHandler = (graphs: Record<string, unknown>, source: 'draft' | 'saved') => void;
type SelectNodeHandler = (graphId: string, nodeId: string) => void;

class PreviewBus {
  private hotReloadHandlers = new Set<HotReloadHandler>();
  private selectNodeHandlers = new Set<SelectNodeHandler>();
  private openScriptHandlers = new Set<() => void>();

  onHotReload(cb: HotReloadHandler): () => void {
    this.hotReloadHandlers.add(cb);
    return () => this.hotReloadHandlers.delete(cb);
  }
  emitHotReload(graphs: Record<string, unknown>, source: 'draft' | 'saved'): void {
    for (const cb of this.hotReloadHandlers) cb(graphs, source);
  }
  onSelectNode(cb: SelectNodeHandler): () => void {
    this.selectNodeHandlers.add(cb);
    return () => this.selectNodeHandlers.delete(cb);
  }
  emitSelectNode(graphId: string, nodeId: string): void {
    for (const cb of this.selectNodeHandlers) cb(graphId, nodeId);
    for (const cb of this.openScriptHandlers) cb();
  }
  onOpenScriptTab(cb: () => void): () => void {
    this.openScriptHandlers.add(cb);
    return () => this.openScriptHandlers.delete(cb);
  }
}

export const previewBus = new PreviewBus();
