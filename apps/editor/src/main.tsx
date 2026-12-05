import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { AccessibilityProvider, I18nProvider, ThemeRoot, ToastProvider } from '@aether/editor-ui';
import { App } from './App.js';
import { initSession } from './api.js';

async function boot(): Promise<void> {
  try {
    await initSession();
  } catch {
    await new Promise((r) => setTimeout(r, 1000));
    await initSession().catch(() => undefined);
  }
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <ThemeRoot>
        <I18nProvider>
          <AccessibilityProvider>
            <ToastProvider>
              <App />
            </ToastProvider>
          </AccessibilityProvider>
        </I18nProvider>
      </ThemeRoot>
    </StrictMode>,
  );
}

void boot();
