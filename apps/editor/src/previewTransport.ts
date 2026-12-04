// Browser transport: real Web Worker running the preview host.
import type { PreviewClientMessage, PreviewHostMessage, PreviewTransport } from '@aether/preview';

export function createBrowserPreviewTransport(): PreviewTransport {
  const worker = new Worker(new URL('./preview-worker.ts', import.meta.url), { type: 'module' });
  const messageCbs = new Set<(m: PreviewHostMessage) => void>();
  const exitCbs = new Set<(info: { code?: number; message?: string }) => void>();
  let exited = false;
  worker.onmessage = (ev: MessageEvent<PreviewHostMessage>) => {
    for (const cb of messageCbs) cb(ev.data);
  };
  worker.onerror = (ev: ErrorEvent) => {
    if (exited) return;
    exited = true;
    for (const cb of exitCbs) cb({ message: ev.message || 'preview worker error' });
  };
  worker.onmessageerror = () => {
    if (exited) return;
    exited = true;
    for (const cb of exitCbs) cb({ message: 'preview worker message error' });
  };
  return {
    post(msg: PreviewClientMessage) {
      worker.postMessage(msg);
    },
    onMessage(cb) {
      messageCbs.add(cb);
      return () => messageCbs.delete(cb);
    },
    onExit(cb) {
      exitCbs.add(cb);
      return () => exitCbs.delete(cb);
    },
    terminate() {
      worker.terminate();
    },
  };
}
