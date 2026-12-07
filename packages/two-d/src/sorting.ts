// G2 render ordering (2.3.0): deterministic painter order for 2D
// drawables. Layers draw in declared order (scene settings
// twoD.layers; unknown layers sort after known ones, by name, so the
// order is total and stable). Within a layer: orderInLayer asc, then
// optional Y-sort (lower world Y draws later = on top), then a stable
// tiebreak on the drawable id so equal keys never flicker.

export interface Drawable2D {
  id: string;
  layer: string;
  orderInLayer: number;
  ySort: boolean;
  /** World Y (used when ySort). */
  y: number;
}

export const DEFAULT_LAYER_ORDER = ['Background', 'Default', 'Foreground', 'UI'];

export function layerIndex(layer: string, layerOrder: string[] = DEFAULT_LAYER_ORDER): number {
  const i = layerOrder.indexOf(layer);
  return i >= 0 ? i : layerOrder.length;
}

/** Total order comparator; returns <0 when a draws before b. */
export function compareDrawables(a: Drawable2D, b: Drawable2D, layerOrder: string[] = DEFAULT_LAYER_ORDER): number {
  const la = layerIndex(a.layer, layerOrder);
  const lb = layerIndex(b.layer, layerOrder);
  if (la !== lb) return la - lb;
  if (la === layerOrder.length && a.layer !== b.layer) return a.layer < b.layer ? -1 : 1;
  if (a.orderInLayer !== b.orderInLayer) return a.orderInLayer - b.orderInLayer;
  if (a.ySort && b.ySort && a.y !== b.y) return b.y - a.y; // lower Y on top (drawn later)
  if (a.id !== b.id) return a.id < b.id ? -1 : 1;
  return 0;
}

/**
 * Assign sequential render orders (0..n-1) in painter order. Returns
 * a new array sorted back-to-front with `renderOrder` attached.
 */
export function assignRenderOrder<T extends Drawable2D>(
  drawables: T[],
  layerOrder: string[] = DEFAULT_LAYER_ORDER,
): (T & { renderOrder: number })[] {
  return [...drawables]
    .sort((a, b) => compareDrawables(a, b, layerOrder))
    .map((d, i) => ({ ...d, renderOrder: i }));
}
