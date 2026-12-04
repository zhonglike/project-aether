// Core controls (M30). All styling flows from CSS variables set by ThemeRoot.
import { useState, type CSSProperties, type ReactNode } from 'react';
import { Icon, type IconName } from './icons.js';

const v = (name: string) => `var(--aether-${name})`;

export function Button({ children, onClick, variant = 'default', disabled, title, style }: {
  children: ReactNode; onClick?: () => void; variant?: 'default' | 'primary' | 'danger' | 'ghost';
  disabled?: boolean; title?: string; style?: CSSProperties;
}) {
  const base: CSSProperties = {
    border: `1px solid ${v('border-strong')}`, borderRadius: 6, padding: '6px 12px',
    cursor: disabled ? 'not-allowed' : 'pointer', fontSize: 13, display: 'inline-flex',
    alignItems: 'center', gap: 6, opacity: disabled ? 0.5 : 1, ...style,
  };
  const variants: Record<string, CSSProperties> = {
    default: { background: v('bg-elevated'), color: v('text') },
    primary: { background: v('accent'), color: v('accent-text'), borderColor: v('accent') },
    danger: { background: v('danger-bg'), color: v('danger'), borderColor: v('danger') },
    ghost: { background: 'transparent', color: v('text-muted'), borderColor: 'transparent' },
  };
  return <button style={{ ...base, ...variants[variant] }} onClick={onClick} disabled={disabled} title={title}>{children}</button>;
}

export function IconButton({ icon, onClick, title, active }: { icon: IconName; onClick?: () => void; title?: string; active?: boolean }) {
  return (
    <button
      onClick={onClick} title={title}
      style={{
        background: active ? v('bg-active') : 'transparent', color: v('text-muted'), border: 'none',
        borderRadius: 6, padding: 6, cursor: 'pointer', display: 'inline-flex',
      }}
    >
      <Icon name={icon} size={16} />
    </button>
  );
}

export function TextInput({ value, onChange, placeholder, onEnter, style }: {
  value: string; onChange: (v: string) => void; placeholder?: string; onEnter?: () => void; style?: CSSProperties;
}) {
  return (
    <input
      value={value} placeholder={placeholder}
      onChange={(e) => onChange(e.target.value)}
      onKeyDown={(e) => { if (e.key === 'Enter') onEnter?.(); }}
      style={{
        background: v('input-bg'), color: v('text'), border: `1px solid ${v('border')}`,
        borderRadius: 6, padding: '6px 8px', fontSize: 13, width: '100%', boxSizing: 'border-box', ...style,
      }}
    />
  );
}

export function NumberInput({ value, onChange, min, max, step = 0.1 }: {
  value: number; onChange: (v: number) => void; min?: number; max?: number; step?: number;
}) {
  const [text, setText] = useState<string | null>(null);
  return (
    <input
      type="number" value={text ?? String(value)} min={min} max={max} step={step}
      onChange={(e) => setText(e.target.value)}
      onBlur={() => {
        const n = Number(text);
        if (text !== null && Number.isFinite(n)) onChange(n);
        setText(null);
      }}
      onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }}
      style={{
        background: v('input-bg'), color: v('text'), border: `1px solid ${v('border')}`,
        borderRadius: 6, padding: '5px 8px', fontSize: 13, width: 84, boxSizing: 'border-box',
      }}
    />
  );
}

export function Select({ value, onChange, options }: {
  value: string; onChange: (v: string) => void; options: { value: string; label: string }[];
}) {
  return (
    <select
      value={value} onChange={(e) => onChange(e.target.value)}
      style={{
        background: v('input-bg'), color: v('text'), border: `1px solid ${v('border')}`,
        borderRadius: 6, padding: '6px 8px', fontSize: 13,
      }}
    >
      {options.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
    </select>
  );
}

export function Checkbox({ checked, onChange, label }: { checked: boolean; onChange: (v: boolean) => void; label?: string }) {
  return (
    <label style={{ display: 'inline-flex', alignItems: 'center', gap: 6, cursor: 'pointer', fontSize: 13 }}>
      <span
        onClick={() => onChange(!checked)}
        style={{
          width: 16, height: 16, borderRadius: 4, border: `1px solid ${v('border-strong')}`,
          background: checked ? v('accent') : v('input-bg'), color: v('accent-text'),
          display: 'inline-flex', alignItems: 'center', justifyContent: 'center',
        }}
      >
        {checked && <Icon name="check" size={12} />}
      </span>
      {label}
    </label>
  );
}

export function Slider({ value, onChange, min, max, step = 0.01 }: {
  value: number; onChange: (v: number) => void; min: number; max: number; step?: number;
}) {
  return (
    <input
      type="range" value={value} min={min} max={max} step={step}
      onChange={(e) => onChange(Number(e.target.value))}
      style={{ accentColor: v('text'), flex: 1 }}
    />
  );
}

export function Badge({ children, tone = 'default' }: { children: ReactNode; tone?: 'default' | 'success' | 'warning' | 'danger' }) {
  const colors = { default: v('text-muted'), success: v('success'), warning: v('warning'), danger: v('danger') };
  return (
    <span style={{
      border: `1px solid ${colors[tone]}`, color: colors[tone], borderRadius: 999,
      padding: '1px 8px', fontSize: 11, whiteSpace: 'nowrap',
    }}>{children}</span>
  );
}

export function ProgressBar({ value }: { value: number }) {
  return (
    <div style={{ height: 6, background: v('bg-active'), borderRadius: 3, overflow: 'hidden' }}>
      <div style={{ height: '100%', width: `${Math.max(0, Math.min(100, value))}%`, background: v('accent'), transition: 'width 120ms' }} />
    </div>
  );
}

export function SectionTitle({ children }: { children: ReactNode }) {
  return (
    <div style={{ fontSize: 11, letterSpacing: 2, color: v('text-faint'), textTransform: 'uppercase', margin: '16px 0 8px' }}>
      {children}
    </div>
  );
}
