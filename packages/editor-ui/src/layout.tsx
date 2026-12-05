// Layout + overlay components (M30): panels, split layout with persistence,
// tabs, tree, menus, dialogs, toasts, command palette, theme root.
import {
  createContext, useCallback, useContext, useEffect, useRef, useState,
  type CSSProperties, type ReactNode,
} from 'react';
import { darkTheme, lightTheme, themeVars, type ThemeTokens } from './tokens.js';
import { Icon, type IconName } from './icons.js';
import { searchCommands } from './shortcuts.js';
import { TextInput } from './controls.js';
import { t, useI18n } from './i18n.js';

const v = (name: string) => `var(--aether-${name})`;

// ---- Theme ------------------------------------------------------------------

interface ThemeCtx { theme: 'dark' | 'light'; tokens: ThemeTokens; toggle: () => void }
const ThemeContext = createContext<ThemeCtx>({ theme: 'dark', tokens: darkTheme, toggle: () => undefined });

export function ThemeRoot({ children }: { children: ReactNode }) {
  const [theme, setTheme] = useState<'dark' | 'light'>(() => {
    try { return (localStorage.getItem('aether-theme') as 'dark' | 'light') || 'dark'; } catch { return 'dark'; }
  });
  const tokens = theme === 'dark' ? darkTheme : lightTheme;
  const toggle = useCallback(() => {
    setTheme((t) => {
      const next = t === 'dark' ? 'light' : 'dark';
      try { localStorage.setItem('aether-theme', next); } catch { /* noop */ }
      return next;
    });
  }, []);
  return (
    <ThemeContext.Provider value={{ theme, tokens, toggle }}>
      <div
        data-aether-theme={theme}
        style={{
          ...(themeVars(tokens) as CSSProperties),
          background: v('bg'), color: v('text'),
          fontFamily: "system-ui, -apple-system, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', 'Noto Sans CJK SC', sans-serif",
          height: '100vh', display: 'flex', flexDirection: 'column',
        }}
      >
        {children}
      </div>
    </ThemeContext.Provider>
  );
}

export function useTheme(): ThemeCtx { return useContext(ThemeContext); }

// ---- Panels & split layout ----------------------------------------------------

export function Panel({ title, children, style, ariaLabel }: { title?: string; children: ReactNode; style?: CSSProperties; ariaLabel?: string }) {
  useI18n();
  return (
    <div role="region" aria-label={ariaLabel ?? title ?? t('ed.localization.panelRegion')} style={{ display: 'flex', flexDirection: 'column', minHeight: 0, ...style }}>
      {title && (
        <div style={{
          padding: '8px 12px', fontSize: 11, letterSpacing: 2, textTransform: 'uppercase',
          color: v('text-faint'), borderBottom: `1px solid ${v('border')}`, flexShrink: 0,
        }}>{title}</div>
      )}
      <div tabIndex={0} style={{ overflowY: 'auto', padding: 12, flex: 1, minHeight: 0 }}>{children}</div>
    </div>
  );
}

/** Two-pane split with draggable divider; size persisted to localStorage. */
export function SplitPane({ id, left, right, defaultSize = 280, direction = 'horizontal' }: {
  id: string; left: ReactNode; right: ReactNode; defaultSize?: number; direction?: 'horizontal' | 'vertical';
}) {
  const storageKey = `aether-layout-${id}`;
  const [size, setSize] = useState<number>(() => {
    try {
      const saved = Number(localStorage.getItem(storageKey));
      return Number.isFinite(saved) && saved > 0 ? saved : defaultSize;
    } catch { return defaultSize; }
  });
  const dragging = useRef(false);
  const horiz = direction === 'horizontal';
  useEffect(() => {
    const move = (e: MouseEvent) => {
      if (!dragging.current) return;
      const next = horiz ? e.clientX : e.clientY;
      setSize(Math.max(160, Math.min(720, next)));
    };
    const up = () => {
      if (dragging.current) {
        dragging.current = false;
        try { localStorage.setItem(storageKey, String(sizeRef.current)); } catch { /* noop */ }
      }
    };
    window.addEventListener('mousemove', move);
    window.addEventListener('mouseup', up);
    return () => { window.removeEventListener('mousemove', move); window.removeEventListener('mouseup', up); };
  }, [horiz, storageKey]);
  const sizeRef = useRef(size);
  sizeRef.current = size;
  return (
    <div style={{ display: 'flex', flexDirection: horiz ? 'row' : 'column', flex: 1, minHeight: 0, minWidth: 0 }}>
      <div style={{ [horiz ? 'width' : 'height']: size, flexShrink: 0, display: 'flex', flexDirection: 'column', minHeight: 0, minWidth: 0 }}>{left}</div>
      <div
        role="separator"
        aria-orientation={horiz ? 'vertical' : 'horizontal'}
        aria-label={t('ed.localization.resizePanel')}
        tabIndex={0}
        onMouseDown={() => { dragging.current = true; }}
        onKeyDown={(e) => {
          const step = e.shiftKey ? 64 : 16;
          let next: number | null = null;
          if (horiz && e.key === 'ArrowLeft') next = sizeRef.current - step;
          if (horiz && e.key === 'ArrowRight') next = sizeRef.current + step;
          if (!horiz && e.key === 'ArrowUp') next = sizeRef.current - step;
          if (!horiz && e.key === 'ArrowDown') next = sizeRef.current + step;
          if (next !== null) {
            e.preventDefault();
            const clamped = Math.max(160, Math.min(720, next));
            setSize(clamped);
            try { localStorage.setItem(storageKey, String(clamped)); } catch { /* noop */ }
          }
        }}
        style={{
          [horiz ? 'width' : 'height']: 5, cursor: horiz ? 'col-resize' : 'row-resize',
          background: v('border'), flexShrink: 0,
        }}
      />
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0, minWidth: 0 }}>{right}</div>
    </div>
  );
}

// ---- Tabs ----------------------------------------------------------------------

export function Tabs({ tabs, active, onChange }: {
  tabs: { id: string; label: string }[]; active: string; onChange: (id: string) => void;
}) {
  const listRef = useRef<HTMLDivElement>(null);
  const focusTab = (idx: number) => {
    const clamped = Math.max(0, Math.min(tabs.length - 1, idx));
    const tab = tabs[clamped];
    if (!tab) return;
    onChange(tab.id);
    listRef.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]')[clamped]?.focus();
  };
  return (
    <div
      ref={listRef}
      role="tablist"
      style={{ display: 'flex', gap: 2, borderBottom: `1px solid ${v('border')}`, overflowX: 'auto' }}
      onKeyDown={(e) => {
        const idx = tabs.findIndex((x) => x.id === active);
        if (e.key === 'ArrowRight') { e.preventDefault(); focusTab(idx + 1); }
        else if (e.key === 'ArrowLeft') { e.preventDefault(); focusTab(idx - 1); }
        else if (e.key === 'Home') { e.preventDefault(); focusTab(0); }
        else if (e.key === 'End') { e.preventDefault(); focusTab(tabs.length - 1); }
      }}
    >
      {tabs.map((tab) => (
        <button
          key={tab.id}
          type="button"
          role="tab"
          aria-selected={tab.id === active}
          tabIndex={tab.id === active ? 0 : -1}
          onClick={() => onChange(tab.id)}
          style={{
            background: 'transparent', border: 'none', padding: '8px 12px', cursor: 'pointer',
            color: tab.id === active ? v('text') : v('text-muted'), fontSize: 13, whiteSpace: 'nowrap',
            borderBottom: tab.id === active ? `2px solid ${v('accent')}` : '2px solid transparent',
          }}
        >{tab.label}</button>
      ))}
    </div>
  );
}

// ---- Tree ----------------------------------------------------------------------

export interface TreeNode {
  id: string;
  label: string;
  icon?: IconName;
  children?: TreeNode[];
}

export function TreeView({ nodes, selectedId, onSelect, depth = 0 }: {
  nodes: TreeNode[]; selectedId: string | null; onSelect: (id: string) => void; depth?: number;
}) {
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const toggle = (id: string) => setCollapsed((prev) => {
    const next = new Set(prev);
    if (next.has(id)) next.delete(id); else next.add(id);
    return next;
  });
  return (
    <div>
      {nodes.map((n) => {
        const hasChildren = (n.children?.length ?? 0) > 0;
        const isCollapsed = collapsed.has(n.id);
        return (
          <div key={n.id}>
            <div
              style={{
                display: 'flex', alignItems: 'center', gap: 4, padding: '4px 6px', borderRadius: 6,
                marginLeft: depth * 14, fontSize: 13,
                background: n.id === selectedId ? v('bg-active') : 'transparent',
              }}
            >
              <button
                type="button"
                aria-label={isCollapsed ? t('ed.localization.expand') : t('ed.localization.collapse')}
                aria-expanded={hasChildren ? !isCollapsed : undefined}
                onClick={() => { if (hasChildren) toggle(n.id); }}
                style={{
                  width: 16, display: 'inline-flex', visibility: hasChildren ? 'visible' : 'hidden',
                  background: 'transparent', border: 'none', padding: 0, cursor: 'pointer', color: 'inherit',
                }}
              >
                <Icon name={isCollapsed ? 'chevronRight' : 'chevronDown'} size={13} />
              </button>
              <button
                type="button"
                aria-current={n.id === selectedId ? 'true' : undefined}
                onClick={() => onSelect(n.id)}
                style={{
                  display: 'inline-flex', alignItems: 'center', gap: 4, background: 'transparent',
                  border: 'none', padding: 0, cursor: 'pointer', color: 'inherit', fontSize: 13,
                  overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap',
                }}
              >
                {n.icon && <Icon name={n.icon} size={14} />}
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{n.label}</span>
              </button>
            </div>
            {hasChildren && !isCollapsed && (
              <TreeView nodes={n.children!} selectedId={selectedId} onSelect={onSelect} depth={depth + 1} />
            )}
          </div>
        );
      })}
    </div>
  );
}

// ---- Menu ----------------------------------------------------------------------

export interface MenuItem { id: string; label: string; icon?: IconName; danger?: boolean; onClick: () => void }

export function DropdownMenu({ trigger, items }: { trigger: ReactNode; items: MenuItem[] }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const handler = (e: MouseEvent) => {
      if (ref.current && !ref.current.contains(e.target as Node)) setOpen(false);
    };
    window.addEventListener('mousedown', handler);
    return () => window.removeEventListener('mousedown', handler);
  }, []);
  return (
    <div ref={ref} style={{ position: 'relative', display: 'inline-block' }}>
      <span
        role="button"
        tabIndex={0}
        aria-haspopup="menu"
        aria-expanded={open}
        onClick={() => setOpen((o) => !o)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setOpen((o) => !o); }
          if (e.key === 'Escape') setOpen(false);
          if (e.key === 'ArrowDown') { e.preventDefault(); setOpen(true); }
        }}
      >{trigger}</span>
      {open && (
        <div
          role="menu"
          onKeyDown={(e) => {
            const items = [...(ref.current?.querySelectorAll<HTMLButtonElement>('[role="menuitem"]') ?? [])];
            const idx = items.indexOf(document.activeElement as HTMLButtonElement);
            if (e.key === 'ArrowDown') { e.preventDefault(); items[Math.min(items.length - 1, idx + 1)]?.focus(); }
            else if (e.key === 'ArrowUp') { e.preventDefault(); items[Math.max(0, idx - 1)]?.focus(); }
            else if (e.key === 'Escape') { e.preventDefault(); setOpen(false); }
          }}
          style={{
          position: 'absolute', top: 'calc(100% + 4px)', left: 0, zIndex: 50, minWidth: 180,
          background: v('bg-elevated'), border: `1px solid ${v('border')}`, borderRadius: 8,
          boxShadow: v('shadow'), padding: 4,
        }}>
          {items.map((item) => (
            <button
              key={item.id}
              type="button"
              role="menuitem"
              onClick={() => { setOpen(false); item.onClick(); }}
              style={{
                display: 'flex', gap: 8, alignItems: 'center', padding: '6px 8px', borderRadius: 6,
                cursor: 'pointer', fontSize: 13, color: item.danger ? v('danger') : v('text'),
                background: 'transparent', border: 'none', width: '100%', textAlign: 'left',
              }}
              onMouseEnter={(e) => { (e.currentTarget as HTMLButtonElement).style.background = v('bg-hover'); }}
              onMouseLeave={(e) => { (e.currentTarget as HTMLButtonElement).style.background = 'transparent'; }}
            >
              {item.icon && <Icon name={item.icon} size={14} />}
              {item.label}
            </button>
          ))}
        </div>
      )}
    </div>
  );
}

// ---- Dialog ----------------------------------------------------------------------

export function Dialog({ open, title, children, onClose }: {
  open: boolean; title: string; children: ReactNode; onClose: () => void;
}) {
  const closeRef = useRef<HTMLButtonElement>(null);
  useEffect(() => { if (open) closeRef.current?.focus(); }, [open ]);
  if (!open) return null;
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={title}
      onClick={onClose}
      onKeyDown={(e) => { if (e.key === 'Escape') onClose(); }}
      style={{
        position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.55)', zIndex: 100,
        display: 'flex', alignItems: 'center', justifyContent: 'center',
      }}
    >
      <div
        onClick={(e) => e.stopPropagation()}
        style={{
          background: v('bg-elevated'), border: `1px solid ${v('border')}`, borderRadius: 10,
          boxShadow: v('shadow'), minWidth: 360, maxWidth: 560, padding: 16,
        }}
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 12 }}>
          <strong style={{ fontSize: 15 }}>{title}</strong>
          <button ref={closeRef} type="button" aria-label={t('ed.localization.close')} onClick={onClose} style={{ cursor: 'pointer', display: 'inline-flex', background: 'transparent', border: 'none', color: 'inherit', padding: 4 }}><Icon name="x" size={16} /></button>
        </div>
        {children}
      </div>
    </div>
  );
}

// ---- Toast ----------------------------------------------------------------------

interface Toast { id: number; text: string; tone: 'info' | 'success' | 'danger' }
const ToastCtx = createContext<{ push: (text: string, tone?: Toast['tone']) => void }>({ push: () => undefined });

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const push = useCallback((text: string, tone: Toast['tone'] = 'info') => {
    const id = Date.now() + Math.random();
    setToasts((t) => [...t, { id, text, tone }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 4200);
  }, []);
  return (
    <ToastCtx.Provider value={{ push }}>
      {children}
      <div aria-live="polite" style={{ position: 'fixed', right: 16, bottom: 16, zIndex: 200, display: 'flex', flexDirection: 'column', gap: 8 }}>
        {toasts.map((t) => (
          <div key={t.id} style={{
            background: v('bg-elevated'), border: `1px solid ${t.tone === 'danger' ? v('danger') : t.tone === 'success' ? v('success') : v('border-strong')}`,
            borderRadius: 8, padding: '10px 14px', boxShadow: v('shadow'), fontSize: 13, maxWidth: 380,
          }}>{t.text}</div>
        ))}
      </div>
    </ToastCtx.Provider>
  );
}

export function useToast(): { push: (text: string, tone?: Toast['tone']) => void } { return useContext(ToastCtx); }

// ---- Command palette ---------------------------------------------------------------

export function CommandPalette({ open, onClose }: { open: boolean; onClose: () => void }) {
  const [query, setQuery] = useState('');
  const [index, setIndex] = useState(0);
  const results = searchCommands(query);
  useEffect(() => { if (open) { setQuery(''); setIndex(0); } }, [open ]);
  if (!open) return null;
  const run = (i: number) => {
    const cmd = results[i];
    if (cmd) { onClose(); cmd.run(); }
  };
  return (
    <div onClick={onClose} style={{ position: 'fixed', inset: 0, background: 'rgba(0,0,0,0.5)', zIndex: 150, display: 'flex', justifyContent: 'center', paddingTop: 90 }}>
      <div
        role="dialog"
        aria-modal="true"
        aria-label={t('ed.localization.commandPalette')}
        onClick={(e) => e.stopPropagation()}
        style={{ width: 520, height: 'fit-content', background: v('bg-elevated'), border: `1px solid ${v('border')}`, borderRadius: 10, boxShadow: v('shadow'), padding: 10 }}
        onKeyDown={(e) => {
          if (e.key === 'ArrowDown') setIndex((i) => Math.min(results.length - 1, i + 1));
          if (e.key === 'ArrowUp') setIndex((i) => Math.max(0, i - 1));
          if (e.key === 'Enter') run(index);
          if (e.key === 'Escape') onClose();
        }}
      >
        <TextInput value={query} onChange={(val) => { setQuery(val); setIndex(0); }} placeholder={t('ed.localization.searchCommands')} autoFocus />
        <div role="listbox" aria-label={t('ed.localization.commandPalette')} style={{ marginTop: 8, maxHeight: 320, overflowY: 'auto' }}>
          {results.map((c, i) => (
            <div
              key={c.id} role="option" aria-selected={i === index} onClick={() => run(i)}
              style={{
                display: 'flex', justifyContent: 'space-between', padding: '7px 9px', borderRadius: 6,
                cursor: 'pointer', fontSize: 13, background: i === index ? v('bg-active') : 'transparent',
              }}
            >
              <span>{c.title}</span>
              {c.shortcut && <span style={{ color: v('text-faint'), fontSize: 12 }}>{c.shortcut}</span>}
            </div>
          ))}
          {results.length === 0 && <div style={{ padding: 9, color: v('text-muted'), fontSize: 13 }}>{t('ed.localization.noCommands')}</div>}
        </div>
      </div>
    </div>
  );
}

// ---- Status bar ----------------------------------------------------------------------

export function StatusBar({ left, right }: { left?: ReactNode; right?: ReactNode }) {
  return (
    <div style={{
      display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '5px 12px',
      borderTop: `1px solid ${v('border')}`, fontSize: 12, color: v('text-muted'), flexShrink: 0,
      background: v('bg-elevated'),
    }}>
      <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>{left}</div>
      <div style={{ display: 'flex', gap: 12, alignItems: 'center' }}>{right}</div>
    </div>
  );
}
