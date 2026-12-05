// Node transport: real worker_threads Worker running the preview host.
// Used by Node-side integration tests (M15 crash matrix). Browser builds
// never import this module (exports "./node").

import { Worker } from 'node:worker_threads';
import { fileURLToPath } from 'node:url';
import type { PreviewClientMessage, PreviewHostMessage } from './protocol.js';
import type { PreviewTransport } from './client.js';

export function createNodePreviewTransport(): PreviewTransport {
  const entry = fileURLToPath(new URL('./node-worker-entry.ts', import.meta.url));
  const worker = new Worker(entry, {
    execArgv: ['--import', 'tsx'],
  });
  const messageCbs = new Set<(m: PreviewHostMessage) => void>();
  const exitCbs = new Set<(info: { code?: number; message?: string }) => void>();
  let exited = false;
  worker.on('message', (m: PreviewHostMessage) => {
    for (const cb of messageCbs) cb(m);
  });
  worker.on('error', (err: Error) => {
    if (exited) return;
    exited = true;
    for (const cb of exitCbs) cb({ message: err.message });
  });
  worker.on('exit', (code) => {
    if (exited) return;
    exited = true;
    for (const cb of exitCbs) cb({ code });
  });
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
      void worker.terminate();
    },
  };
}
