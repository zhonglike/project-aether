// F3 keyboard shortcut cheatsheet: renders the single-source
// catalog for the current editor mode. Global entries come from the
// live command registry, so everything listed actually works.
import { useEffect, useState } from 'react';
import {
  SectionTitle, t, useI18n,
} from '@aether/editor-ui';
import { buildCheatsheet, type CheatsheetSection } from './shortcutsCatalog.js';
import { useEditor } from './store.js';

export function ShortcutsPanel() {
  useI18n(); // M35: re-render on locale change
  const mode = useEditor((s) => s.mode);
  const [sections, setSections] = useState<CheatsheetSection[]>([]);

  useEffect(() => {
    setSections(buildCheatsheet(mode));
    (window as unknown as Record<string, unknown>)['__aetherShortcuts'] = {
      sections: () => buildCheatsheet(mode),
    };
  }, [mode]);

  return (
    <div style={{ marginTop: 12 }} data-testid="shortcut-cheatsheet">
      <SectionTitle>{t('ed.shortcutspanel.3610b6')}{mode === 'developer' ? t('ed.shortcutspanel.16ab0c') : t('ed.shortcutspanel.a5f7ad')}）</SectionTitle>
      {sections.map((sec) => (
        <div key={sec.title} style={{ marginTop: 10 }}>
          <div style={{ fontSize: 12, color: 'var(--aether-text-muted)', marginBottom: 4 }}>{sec.title}</div>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
            {sec.entries.map((e) => (
              <div key={e.id} style={{ display: 'flex', gap: 10, fontSize: 12 }}>
                <span style={{
                  fontFamily: 'monospace', minWidth: 130, padding: '1px 6px',
                  border: '1px solid var(--aether-border)', borderRadius: 4, textAlign: 'center',
                }}>{e.keys}</span>
                <span>{e.label}</span>
              </div>
            ))}
          </div>
        </div>
      ))}
    </div>
  );
}
