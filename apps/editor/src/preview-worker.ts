// Browser Web Worker entry for the M15 preview host. The preview
// GameRuntime executes ONLY here — never on the editor main thread.
import { PreviewHostCore } from '@aether/preview';
import type { PreviewClientMessage } from '@aether/preview';

const host = new PreviewHostCore({
  send: (msg) => {
    (self as unknown as Worker).postMessage(msg);
  },
  onCrashRequest: () => {
    // Real crash: an UNCAUGHT throw surfaces as an error event on the
    // parent Worker object (a synchronous throw would be caught by the
    // host queue; self.close() alone never notifies the parent). The
    // deferred close then terminates the worker for real.
    setTimeout(() => {
      throw new Error('preview crash injected');
    }, 10);
    setTimeout(() => {
      (self as unknown as { close: () => void }).close();
    }, 80);
  },
});

self.onmessage = (ev: MessageEvent<PreviewClientMessage>) => {
  void host.handle(ev.data);
};
