// F3 shortcut catalog: single source of truth for every keyboard
// shortcut in the editor. Dispatch code consumes these constants
// directly (Viewport, PreviewPanel), global commands come from the
// live editor-ui registry, and the cheatsheet renders this catalog —
// so a listed shortcut always has a real handler behind it.
import { listCommands } from '@aether/editor-ui';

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
  { id: 'gizmo.translate', keys: 'W', label: '移动工具', context: 'viewport' },
  { id: 'gizmo.rotate', keys: 'E', label: '旋转工具', context: 'viewport' },
  { id: 'gizmo.scale', keys: 'R', label: '缩放工具', context: 'viewport' },
  { id: 'viewport.focusSelection', keys: 'F', label: '聚焦所选实体', context: 'viewport' },
  { id: 'viewport.cancelDrag', keys: 'Esc', label: '取消拖动', context: 'viewport' },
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
  moveForward: '前进', moveBack: '后退', moveLeft: '左移', moveRight: '右移',
  jump: '跳跃', sprint: '疾跑', interact: '互动', cameraToggle: '切换视角',
};

const PREVIEW_KEY_LABELS: Record<string, string> = {
  KeyW: 'W', KeyS: 'S', KeyA: 'A', KeyD: 'D', KeyE: 'E', KeyF: 'F', KeyC: 'C',
  ArrowUp: '↑', ArrowDown: '↓', ArrowLeft: '←', ArrowRight: '→',
  Space: '空格', ShiftLeft: 'Shift', ShiftRight: 'Shift',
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
  { id: 'palette.next', keys: '↓', label: '命令面板：下一条', context: 'palette' },
  { id: 'palette.prev', keys: '↑', label: '命令面板：上一条', context: 'palette' },
  { id: 'palette.run', keys: 'Enter', label: '命令面板：执行', context: 'palette' },
  { id: 'palette.close', keys: 'Esc', label: '命令面板：关闭', context: 'palette' },
];

export const SELECTION_SHORTCUTS: ShortcutEntry[] = [
  { id: 'selection.additive', keys: 'Ctrl/Cmd+点击', label: '多选（增减）', context: 'selection' },
  { id: 'selection.box', keys: 'Shift+拖拽', label: '框选', context: 'selection' },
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
    return [{ title: '实时预览（游戏输入）', entries: PREVIEW_SHORTCUTS }];
  }
  return [
    { title: '全局命令', entries: globalShortcuts() },
    { title: '视口', entries: VIEWPORT_SHORTCUTS },
    { title: '选择', entries: SELECTION_SHORTCUTS },
    { title: '命令面板', entries: PALETTE_SHORTCUTS },
    { title: '实时预览（游戏输入）', entries: PREVIEW_SHORTCUTS },
  ];
}
