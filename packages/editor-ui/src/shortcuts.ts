// Keyboard shortcut registry + command palette backing store (M30).
import { useEffect } from 'react';

export interface EditorCommand {
  id: string;
  title: string;
  shortcut?: string; // e.g. 'ctrl+z'
  run: () => void;
}

const commands = new Map<string, EditorCommand>();

export function registerCommand(cmd: EditorCommand): () => void {
  commands.set(cmd.id, cmd);
  return () => commands.delete(cmd.id);
}

export function listCommands(): EditorCommand[] {
  return [...commands.values()];
}

export function searchCommands(query: string): EditorCommand[] {
  const q = query.trim().toLowerCase();
  if (!q) return listCommands();
  return listCommands().filter((c) => c.title.toLowerCase().includes(q) || c.id.toLowerCase().includes(q));
}

export function normalizeShortcut(e: KeyboardEvent): string {
  const parts: string[] = [];
  if (e.ctrlKey || e.metaKey) parts.push('ctrl');
  if (e.altKey) parts.push('alt');
  if (e.shiftKey) parts.push('shift');
  parts.push(e.key.toLowerCase());
  return parts.join('+');
}

/** Find the registered command bound to a normalized combo, if any. */
export function findCommandForCombo(combo: string): EditorCommand | undefined {
  for (const cmd of commands.values()) {
    if (cmd.shortcut === combo) return cmd;
  }
  return undefined;
}

/** Global shortcut dispatch. Ignores keystrokes while typing in inputs (except ctrl combos). */
export function useShortcuts(enabled = true): void {
  useEffect(() => {
    if (!enabled) return;
    const handler = (e: KeyboardEvent) => {
      const target = e.target as HTMLElement | null;
      const typing = target && (target.tagName === 'INPUT' || target.tagName === 'TEXTAREA' || target.isContentEditable);
      const combo = normalizeShortcut(e);
      if (typing && !combo.startsWith('ctrl')) return;
      for (const cmd of commands.values()) {
        if (cmd.shortcut === combo) {
          e.preventDefault();
          cmd.run();
          return;
        }
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [enabled]);
}
