// F3 shortcut catalog: single source of truth for every keyboard
// shortcut in the editor. Dispatch code consumes these constants
// directly (Viewport, PreviewPanel), global commands come from the
// live editor-ui registry, and the cheatsheet renders this catalog —
// so a listed shortcut always has a real handler behind it.
import {
  listCommands, t, useI18n,
} from '@aether/editor-ui';

export type ShortcutContext = 'global' | 'viewport' | 'preview' | 'palette' | 'selection';

export interface ShortcutEntry {
  id: string;
  /** Display form, e.g. 'Ctrl+Z', 'W', 'Shift+拖拽'. */
  keys: string;
  label: string;
  context: ShortcutContext;
  /** Registry command id for global entries. */
  commandId?: string | undefined;
}

/** Viewport key -> action map consumed by Viewport's keydown handler. */
export const VIEWPORT_KEY_ACTIONS: Record<string, string> = {
  w: 'gizmo.translate',
  e: 'gizmo.rotate',
  r: 'gizmo.scale',
  f: 'viewport.focusSelection',
  escape: 'viewport.cancelDrag',
};

export const VIEWPORT_SHORTCUTS: ShortcutEntry[] = [
  { id: 'gizmo.translate', keys: 'W', label: t('ed.shortcutscatalogts.061de3'), context: 'viewport' },
  { id: 'gizmo.rotate', keys: 'E', label: t('ed.shortcutscatalogts.38ece0'), context: 'viewport' },
  { id: 'gizmo.scale', keys: 'R', label: t('ed.shortcutscatalogts.57d0ca'), context: 'viewport' },
  { id: 'viewport.focusSelection', keys: 'F', label: t('ed.shortcutscatalogts.bfba7c'), context: 'viewport' },
  { id: 'viewport.cancelDrag', keys: 'Esc', label: t('ed.shortcutscatalogts.f66e93'), context: 'viewport' },
];

/** Preview game-input bindings (KeyboardEvent.code -> action), consumed by PreviewPanel. */
export const PREVIEW_BINDINGS: Record<string, string> = {
  KeyW: 'moveForward', ArrowUp: 'moveForward',
  KeyS: 'moveBack', ArrowDown: 'moveBack',
  KeyA: 'moveLeft', ArrowLeft: 'moveLeft',
  KeyD: 'moveRight', ArrowRight: 'moveRight',
  Space: 'jump', ShiftLeft: 'sprint', ShiftRight: 'sprint',
  KeyE: 'interact', KeyF: 'interact', KeyC: 'cameraToggle',
};

const PREVIEW_LABELS: Record<string, string> = {
  moveForward: t('ed.shortcutscatalogts.320ffe'), moveBack: t('ed.shortcutscatalogts.4cf4c1'), moveLeft: t('ed.shortcutscatalogts.c0d4e9'), moveRight: t('ed.shortcutscatalogts.c16f4a'),
  jump: t('ed.shortcutscatalogts.cb55b5'), sprint: t('ed.shortcutscatalogts.cc8408'), interact: t('ed.shortcutscatalogts.477f5f'), cameraToggle: t('ed.shortcutscatalogts.c4b800'),
};

const PREVIEW_KEY_LABELS: Record<string, string> = {
  KeyW: 'W', KeyS: 'S', KeyA: 'A', KeyD: 'D', KeyE: 'E', KeyF: 'F', KeyC: 'C',
  ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→',
  Space: t('ed.shortcutscatalogts.816bea'), ShiftLeft: 'Shift', ShiftRight: 'Shift',
};

export const PREVIEW_SHORTCUTS: ShortcutEntry[] = (() => {
  const byAction = new Map<string, string[]>();
  for (const [code, action] of Object.entries(PREVIEW_BINDINGS)) {
    const list = byAction.get(action) ?? [];
    list.push(PREVIEW_KEY_LABELS[code] ?? code);
    byAction.set(action, list);
  }
  return [...byAction.entries()].map(([action, keys]) => ({
    id: `preview.${action}`,
    keys: [...new Set(keys)].join(' / '),
    label: PREVIEW_LABELS[action] ?? action,
    context: 'preview' as const,
  }));
})();

export const PALETTE_SHORTCUTS: ShortcutEntry[] = [
  { id: 'palette.next', keys: '↓', label: t('ed.shortcutscatalogts.2788f6'), context: 'palette' },
  { id: 'palette.prev', keys: '↑', label: t('ed.shortcutscatalogts.2e336f'), context: 'palette' },
  { id: 'palette.run', keys: 'Enter', label: t('ed.shortcutscatalogts.6b90e7'), context: 'palette' },
  { id: 'palette.close', keys: 'Esc', label: t('ed.shortcutscatalogts.628523'), context: 'palette' },
];

export const SELECTION_SHORTCUTS: ShortcutEntry[] = [
  { id: 'selection.additive', keys: t('ed.shortcutscatalogts.fee666'), label: t('ed.shortcutscatalogts.4084b1'), context: 'selection' },
  { id: 'selection.box', keys: t('ed.shortcutscatalogts.744055'), label: t('ed.shortcutscatalogts.849c2e'), context: 'selection' },
];

function formatCombo(combo: string): string {
  return combo.split('+').map((p) => (p === 'ctrl' ? 'Ctrl' : p === 'shift' ? 'Shift' : p === 'alt' ? 'Alt' : p === 'delete' ? 'Delete' : p.toUpperCase())).join('+');
}

/** Global entries come from the live command registry (listed = registered). */
export function globalShortcuts(): ShortcutEntry[] {
  return listCommands()
    .filter((c) => c.shortcut)
    .map((c) => ({ id: c.id, keys: formatCombo(c.shortcut!), label: c.title, context: 'global' as const, commandId: c.id }));
}

export interface CheatsheetSection { title: string; entries: ShortcutEntry[] }

/** Sections available in the given editor mode. */
export function buildCheatsheet(mode: 'developer' | 'player'): CheatsheetSection[] {
  if (mode === 'player') {
    return [{ title: t('ed.shortcutscatalogts.c7e75b'), entries: PREVIEW_SHORTCUTS }];
  }
  return [
    { title: t('ed.shortcutscatalogts.249a0e'), entries: globalShortcuts() },
    { title: t('ed.shortcutscatalogts.23a42e'), entries: VIEWPORT_SHORTCUTS },
    { title: t('ed.shortcutscatalogts.70b208'), entries: SELECTION_SHORTCUTS },
    { title: t('ed.shortcutscatalogts.5c28d8'), entries: PALETTE_SHORTCUTS },
    { title: t('ed.shortcutscatalogts.c7e75b'), entries: PREVIEW_SHORTCUTS },
  ];
}
