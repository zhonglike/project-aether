// Node worker_threads entry for the preview host (tests only).
import { parentPort } from 'node:worker_threads';
import { PreviewHostCore } from './host-core.js';
import type { PreviewClientMessage } from './protocol.js';

if (!parentPort) throw new Error('node-worker-entry must run inside worker_threads');

const host = new PreviewHostCore({
  send: (msg) => parentPort!.postMessage(msg),
  onCrashRequest: () => {
    // Real termination: the parent observes a genuine worker exit.
    process.exit(43);
  },
});

parentPort!.on('message', (msg: PreviewClientMessage) => {
  void host.handle(msg);
});
