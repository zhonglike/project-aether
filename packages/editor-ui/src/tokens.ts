// Design tokens: single source for color/spacing/typography (M30).
// Themes are applied as CSS variables on a root element.
export interface ThemeTokens {
  bg: string; bgElevated: string; bgHover: string; bgActive: string;
  border: string; borderStrong: string;
  text: string; textMuted: string; textFaint: string;
  accent: string; accentText: string;
  danger: string; dangerBg: string; success: string; warning: string;
  /** Focus indicator color (WCAG non-text contrast >= 3:1 on bg surfaces). */
  focus: string;
  inputBg: string; shadow: string;
}

export const darkTheme: ThemeTokens = {
  bg: '#0a0a0a', bgElevated: '#141414', bgHover: '#1c1c1c', bgActive: '#242424',
  border: '#262626', borderStrong: '#737373',
  text: '#ececec', textMuted: '#a3a3a3', textFaint: '#8f8f8f',
  accent: '#e8e8e8', accentText: '#0a0a0a',
  danger: '#f87171', dangerBg: '#2a1212', success: '#4ade80', warning: '#fbbf24',
  focus: '#7fd4ff',
  inputBg: '#101010', shadow: '0 8px 32px rgba(0,0,0,0.55)',
};

export const lightTheme: ThemeTokens = {
  bg: '#f7f7f7', bgElevated: '#ffffff', bgHover: '#efefef', bgActive: '#e4e4e4',
  border: '#e2e2e2', borderStrong: '#767676',
  text: '#161616', textMuted: '#555555', textFaint: '#666666',
  accent: '#161616', accentText: '#ffffff',
  danger: '#b91c1c', dangerBg: '#fdecec', success: '#166534', warning: '#b45309',
  focus: '#005fcc',
  inputBg: '#ffffff', shadow: '0 8px 32px rgba(0,0,0,0.14)',
};

export const spacing = { xs: 4, sm: 8, md: 12, lg: 16, xl: 24 } as const;
export const radius = { sm: 4, md: 6, lg: 8 } as const;
export const font = {
  family: "system-ui, -apple-system, 'Segoe UI', 'PingFang SC', 'Microsoft YaHei', 'Noto Sans CJK SC', sans-serif",
  mono: "ui-monospace, 'Cascadia Code', Consolas, monospace",
  size: { xs: 11, sm: 12, md: 13, lg: 15, xl: 18 },
} as const;

export function themeVars(t: ThemeTokens): Record<string, string> {
  return {
    '--aether-bg': t.bg, '--aether-bg-elevated': t.bgElevated, '--aether-bg-hover': t.bgHover,
    '--aether-bg-active': t.bgActive, '--aether-border': t.border, '--aether-border-strong': t.borderStrong,
    '--aether-text': t.text, '--aether-text-muted': t.textMuted, '--aether-text-faint': t.textFaint,
    '--aether-accent': t.accent, '--aether-accent-text': t.accentText,
    '--aether-danger': t.danger, '--aether-danger-bg': t.dangerBg, '--aether-success': t.success,
    '--aether-warning': t.warning, '--aether-focus': t.focus, '--aether-input-bg': t.inputBg, '--aether-shadow': t.shadow,
  };
}
