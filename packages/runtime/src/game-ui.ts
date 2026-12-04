// Game UI runtime (M31 baseline): widget tree model + HUD state.
// Rendering binds to DOM in the player; the model is testable headless.
export interface UiWidget {
  id: string;
  kind: 'label' | 'button' | 'bar' | 'panel' | 'image';
  text?: string;
  /** 0..1 for bars */
  value?: number;
  visible: boolean;
  anchor: 'top-left' | 'top-center' | 'top-right' | 'bottom-left' | 'bottom-center' | 'bottom-right' | 'center';
  onClick?: () => void;
  children: UiWidget[];
}

export class GameUi {
  private widgets = new Map<string, UiWidget>();
  private listeners = new Set<() => void>();

  add(widget: Omit<UiWidget, 'children' | 'visible'> & Partial<Pick<UiWidget, 'children' | 'visible'>>): UiWidget {
    const w: UiWidget = { visible: true, children: [], ...widget };
    this.widgets.set(w.id, w);
    this.emit();
    return w;
  }

  get(id: string): UiWidget | undefined {
    return this.widgets.get(id);
  }

  setText(id: string, text: string): void {
    const w = this.widgets.get(id);
    if (w) { w.text = text; this.emit(); }
  }

  setValue(id: string, value: number): void {
    const w = this.widgets.get(id);
    if (w) { w.value = Math.max(0, Math.min(1, value)); this.emit(); }
  }

  setVisible(id: string, visible: boolean): void {
    const w = this.widgets.get(id);
    if (w) { w.visible = visible; this.emit(); }
  }

  click(id: string): boolean {
    const w = this.widgets.get(id);
    if (!w || !w.visible || !w.onClick) return false;
    w.onClick();
    return true;
  }

  list(): UiWidget[] {
    return [...this.widgets.values()];
  }

  onChange(fn: () => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  private emit(): void {
    for (const fn of this.listeners) fn();
  }
}

/** Standard HUD: health bar + score + objective label. */
export function createHud(ui: GameUi): void {
  ui.add({ id: 'health', kind: 'bar', value: 1, anchor: 'bottom-left' });
  ui.add({ id: 'score', kind: 'label', text: '0', anchor: 'top-right' });
  ui.add({ id: 'objective', kind: 'label', text: '', anchor: 'top-center' });
}
