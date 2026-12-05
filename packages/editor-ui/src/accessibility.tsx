// M35 editor accessibility: UI scaling, reduced motion, visible focus
// indicators and the WCAG contrast audit pairs for the editor themes.
// Settings persist in localStorage; reduced motion defaults to the OS
// preference on first run.
import {
  createContext, useContext, useEffect, useState,
  type CSSProperties, type ReactNode,
} from 'react';
import { normalizeA11y, type ContrastPairResult } from '@aether/localization';
import type { ThemeTokens } from './tokens.js';

export interface EditorA11ySettings {
  uiScale: number;
  reducedMotion: boolean;
}

export function normalizeEditorA11y(raw: Partial<EditorA11ySettings> | undefined): EditorA11ySettings {
  const n = normalizeA11y({ uiScale: raw?.uiScale, reducedMotion: raw?.reducedMotion });
  return { uiScale: n.uiScale, reducedMotion: n.reducedMotion };
}

const STORAGE_KEY = 'aether-editor-a11y';

function readStored(): EditorA11ySettings {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (raw) return normalizeEditorA11y(JSON.parse(raw) as Partial<EditorA11ySettings>);
  } catch { /* fall through to OS preference */ }
  let reduced = false;
  try { reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches; } catch { /* noop */ }
  return { uiScale: 1, reducedMotion: reduced };
}

interface A11yCtx {
  settings: EditorA11ySettings;
  setUiScale: (v: number) => void;
  setReducedMotion: (v: boolean) => void;
}

const Ctx = createContext<A11yCtx>({
  settings: { uiScale: 1, reducedMotion: false },
  setUiScale: () => undefined,
  setReducedMotion: () => undefined,
});

const GLOBAL_CSS = `
[data-aether-theme] :focus-visible {
  outline: 3px solid var(--aether-focus, #7fd4ff) !important;
  outline-offset: 2px !important;
}
[data-aether-reduced-motion="true"] *,
[data-aether-reduced-motion="true"] *::before,
[data-aether-reduced-motion="true"] *::after {
  animation-duration: 0.01ms !important;
  animation-iteration-count: 1 !important;
  transition-duration: 0.01ms !important;
  scroll-behavior: auto !important;
}
`;

export function AccessibilityProvider({ children }: { children: ReactNode }) {
  const [settings, setSettings] = useState<EditorA11ySettings>(() => readStored());

  useEffect(() => {
    try { localStorage.setItem(STORAGE_KEY, JSON.stringify(settings)); } catch { /* noop */ }
    document.documentElement.dataset['aetherReducedMotion'] = settings.reducedMotion ? 'true' : 'false';
    document.documentElement.style.setProperty('--aether-ui-scale', String(settings.uiScale));
  }, [settings]);

  const setUiScale = (v: number) => setSettings((s) => normalizeEditorA11y({ ...s, uiScale: v }));
  const setReducedMotion = (v: boolean) => setSettings((s) => ({ ...s, reducedMotion: v }));

  const rootStyle = {
    height: '100%',
    minHeight: 0,
    display: 'flex',
    flexDirection: 'column',
    zoom: settings.uiScale,
  } as CSSProperties;

  return (
    <Ctx.Provider value={{ settings, setUiScale, setReducedMotion }}>
      <style>{GLOBAL_CSS}</style>
      <div data-aether-a11y-root="" data-aether-reduced-motion={settings.reducedMotion ? 'true' : 'false'} style={rootStyle}>
        {children}
      </div>
    </Ctx.Provider>
  );
}

export function useEditorA11y(): A11yCtx {
  return useContext(Ctx);
}

/** WCAG audit pairs for an editor theme (text pairs at AA normal 4.5,
 *  focus/control-boundary pairs at AA large/UI 3.0). */
export function editorContrastPairs(t: ThemeTokens): { name: string; fg: string; bg: string; usage: ContrastPairResult['usage'] }[] {
  return [
    { name: 'text on bg', fg: t.text, bg: t.bg, usage: 'text' },
    { name: 'text on bgElevated', fg: t.text, bg: t.bgElevated, usage: 'text' },
    { name: 'text on inputBg', fg: t.text, bg: t.inputBg, usage: 'text' },
    { name: 'textMuted on bg', fg: t.textMuted, bg: t.bg, usage: 'text' },
    { name: 'textMuted on bgElevated', fg: t.textMuted, bg: t.bgElevated, usage: 'text' },
    { name: 'textFaint on bg', fg: t.textFaint, bg: t.bg, usage: 'text' },
    { name: 'textFaint on bgElevated', fg: t.textFaint, bg: t.bgElevated, usage: 'text' },
    { name: 'accentText on accent', fg: t.accentText, bg: t.accent, usage: 'text' },
    { name: 'danger on bg', fg: t.danger, bg: t.bg, usage: 'text' },
    { name: 'danger on bgElevated', fg: t.danger, bg: t.bgElevated, usage: 'text' },
    { name: 'danger on dangerBg', fg: t.danger, bg: t.dangerBg, usage: 'text' },
    { name: 'success on bg', fg: t.success, bg: t.bg, usage: 'text' },
    { name: 'success on bgElevated', fg: t.success, bg: t.bgElevated, usage: 'text' },
    { name: 'warning on bg', fg: t.warning, bg: t.bg, usage: 'text' },
    { name: 'warning on bgElevated', fg: t.warning, bg: t.bgElevated, usage: 'text' },
    { name: 'focus on bg', fg: t.focus, bg: t.bg, usage: 'ui-component' },
    { name: 'focus on bgElevated', fg: t.focus, bg: t.bgElevated, usage: 'ui-component' },
    { name: 'borderStrong on bg', fg: t.borderStrong, bg: t.bg, usage: 'ui-component' },
    { name: 'borderStrong on bgElevated', fg: t.borderStrong, bg: t.bgElevated, usage: 'ui-component' },
    { name: 'borderStrong on inputBg', fg: t.borderStrong, bg: t.inputBg, usage: 'ui-component' },
  ];
}
