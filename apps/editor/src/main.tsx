import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { App } from './App.js';
import { initSession } from './api.js';

async function boot(): Promise<void> {
  try {
    await initSession();
  } catch {
    // Backend may start after the editor; App shows a connecting state and
    // init() will surface errors. Retry session init once.
    await new Promise((r) => setTimeout(r, 1000));
    await initSession().catch(() => undefined);
  }
  createRoot(document.getElementById('root')!).render(
    <StrictMode>
      <App />
    </StrictMode>,
  );
}

void boot();
