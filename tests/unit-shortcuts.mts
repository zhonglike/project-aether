// F3 shortcut catalog unit checks: every listed shortcut has a real
// handler — global entries resolve in the live registry and dispatch,
// viewport/preview entries match the dispatch constants.
// Run: npx tsx tests/unit-shortcuts.mts
import {
  findCommandForCombo, listCommands, normalizeShortcut, registerCommand,
} from '../packages/editor-ui/src/index.js';
import {
  PREVIEW_BINDINGS, PREVIEW_SHORTCUTS, VIEWPORT_KEY_ACTIONS, VIEWPORT_SHORTCUTS,
  buildCheatsheet, globalShortcuts,
} from '../apps/editor/src/shortcutsCatalog.js';

let failures = 0;
function check(name: string, cond: boolean, detail = ''): void {
  if (cond) console.log(`  ok: ${name}`);
  else { failures++; console.error(`  FAIL: ${name} ${detail}`); }
}

// Register the same global commands the App registers.
let undoRuns = 0;
const disposers = [
  registerCommand({ id: 'edit.undo', title: '撤销', shortcut: 'ctrl+z', run: () => { undoRuns++; } }),
  registerCommand({ id: 'edit.redo', title: '重做', shortcut: 'ctrl+shift+z', run: () => {} }),
  registerCommand({ id: 'scene.saveClose', title: '保存并关闭', shortcut: 'ctrl+s', run: () => {} }),
  registerCommand({ id: 'palette.open', title: '搜索命令', shortcut: 'ctrl+k', run: () => {} }),
  registerCommand({ id: 'entity.delete', title: '删除', shortcut: 'delete', run: () => {} }),
  registerCommand({ id: 'entity.duplicate', title: '复制所选', shortcut: 'ctrl+d', run: () => {} }),
  registerCommand({ id: 'entity.group', title: '分组所选', shortcut: 'ctrl+g', run: () => {} }),
  registerCommand({ id: 'theme.toggle', title: '切换主题', run: () => {} }),
];

const globals = globalShortcuts();
check('global entries exclude shortcut-less commands', globals.length === 7 && !globals.some((g) => g.id === 'theme.toggle'));
check('every global entry resolves to a registered command', globals.every((g) => listCommands().some((c) => c.id === g.commandId)));
check('display formatting', globals.find((g) => g.id === 'edit.undo')!.keys === 'Ctrl+Z' && globals.find((g) => g.id === 'edit.redo')!.keys === 'Ctrl+Shift+Z');

// Dispatch simulation: normalized combos find and run their command.
const fakeEvent = { ctrlKey: true, metaKey: false, altKey: false, shiftKey: false, key: 'z' } as KeyboardEvent;
const combo = normalizeShortcut(fakeEvent);
check('normalize ctrl+z', combo === 'ctrl+z', combo);
const found = findCommandForCombo(combo);
check('combo finds undo command', found?.id === 'edit.undo');
found?.run();
check('dispatch runs handler', undoRuns === 1);
check('unknown combo finds nothing', findCommandForCombo('ctrl+alt+q') === undefined);

// Viewport catalog <-> dispatch table are the same source.
check('viewport entries cover every dispatch action',
  VIEWPORT_SHORTCUTS.every((e) => Object.values(VIEWPORT_KEY_ACTIONS).includes(e.id))
  && Object.values(VIEWPORT_KEY_ACTIONS).every((a) => VIEWPORT_SHORTCUTS.some((e) => e.id === a)));
check('viewport keys unique', new Set(Object.keys(VIEWPORT_KEY_ACTIONS)).size === Object.keys(VIEWPORT_KEY_ACTIONS).length);

// Preview catalog derived from the bindings PreviewPanel consumes.
const boundActions = new Set(Object.values(PREVIEW_BINDINGS));
check('preview entries cover every bound action',
  PREVIEW_SHORTCUTS.length === boundActions.size
  && PREVIEW_SHORTCUTS.every((e) => boundActions.has(e.id.replace('preview.', ''))));

// Mode filtering: player mode lists only preview input.
const player = buildCheatsheet('player');
check('player cheatsheet is preview-only', player.length === 1 && player[0]!.entries.every((e) => e.context === 'preview'));
const dev = buildCheatsheet('developer');
check('developer cheatsheet has all contexts', dev.map((s) => s.title).join(',').includes('全局命令') && dev.length === 5);
const allIds = dev.flatMap((s) => s.entries.map((e) => e.id));
check('no duplicate shortcut ids in cheatsheet', new Set(allIds).size === allIds.length);

disposers.forEach((d) => d());
if (failures > 0) { console.error(`\n${failures} FAILURES`); process.exit(1); }
console.log('\nUNIT SHORTCUTS PASS');
