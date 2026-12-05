// M27 plugin sandbox bootstrap. Runs INSIDE the plugin child process
// (spawned with `node --permission` + fs-read limited to the plugin dir
// and this assets dir). Wires the typed PluginApi to JSON-lines over
// stdio, imports the plugin entry, and dispatches lifecycle/invoke/
// nodeEval messages. Plugin code never runs in the host process.
import { register } from 'node:module';
import { createInterface } from 'node:readline';
import { pathToFileURL } from 'node:url';
import * as path from 'node:path';

const pluginId = process.env.AETHER_PLUGIN_ID ?? 'unknown';
const pluginDir = process.env.AETHER_PLUGIN_DIR ?? '';
const entryRel = process.env.AETHER_PLUGIN_ENTRY ?? 'index.mjs';
const sdkVersion = process.env.AETHER_SDK_VERSION ?? '1.0.0';
const bootstrapDir = process.env.AETHER_BOOTSTRAP_DIR ?? path.dirname(new URL(import.meta.url).pathname);

// Plugins must not signal other processes. Self-termination stays possible
// (it only ends this sandbox; the host treats it as a crash).
process.kill = () => { throw new Error('PLUGIN_SANDBOX_DENIED: process.kill is not available to plugins'); };

register(pathToFileURL(path.join(bootstrapDir, 'module-guard.mjs')).href, import.meta.url);

let seq = 0;
const pending = new Map();
function send(msg) {
  process.stdout.write(`${JSON.stringify(msg)}\n`);
}
function request(method, params) {
  const id = ++seq;
  return new Promise((resolve, reject) => {
    pending.set(id, { resolve, reject });
    send({ kind: 'request', id, method, params });
  });
}

const api = {
  pluginId,
  sdkVersion,
  scene: {
    getSnapshot: () => request('scene.getSnapshot', {}),
    submitCommand: (req) => request('scene.submitCommand', { ...req }),
    submitTransaction: (req) => request('scene.submitTransaction', { ...req }),
    undoOwn: () => request('scene.undoOwn', {}),
    redoOwn: () => request('scene.redoOwn', {}),
  },
  assets: {
    list: () => request('assets.list', {}),
    import: (req) => request('assets.import', { ...req }),
  },
  diagnostics: {
    get: () => request('diagnostics.get', {}),
  },
  storage: {
    get: (key) => request('storage.get', { key }),
    set: (key, value) => request('storage.set', { key, value }),
    delete: (key) => request('storage.delete', { key }),
    keys: () => request('storage.keys', {}),
  },
  script: {
    registerNode: (def) => request('script.registerNode', { def }),
  },
  preview: {
    run: (opts) => request('preview.run', { ...(opts ?? {}) }),
  },
  log: (level, message) => send({ kind: 'log', level, message: String(message).slice(0, 2000) }),
};

let mod = null;
async function loadModule() {
  const entryUrl = pathToFileURL(path.join(pluginDir, entryRel)).href;
  const imported = await import(entryUrl);
  mod = imported.default ?? imported;
  if (!mod || typeof mod.activate !== 'function') {
    throw new Error('plugin entry must default-export a module with activate(api)');
  }
}

function errPayload(e) {
  return { code: e && e.code ? String(e.code) : 'PLUGIN_ERROR', message: e instanceof Error ? e.message : String(e) };
}

const rl = createInterface({ input: process.stdin, terminal: false });
rl.on('line', async (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return; }
  try {
    if (msg.kind === 'response') {
      const p = pending.get(msg.id);
      if (p) {
        pending.delete(msg.id);
        if (msg.ok) p.resolve(msg.result);
        else p.reject(Object.assign(new Error(msg.error?.message ?? 'request failed'), { code: msg.error?.code }));
      }
      return;
    }
    if (msg.kind === 'lifecycle') {
      try {
        if (msg.event === 'activate') await mod.activate(api);
        else if (msg.event === 'deactivate') await mod.deactivate?.();
        send({ kind: 'lifecycleAck', event: msg.event, ok: true });
        if (msg.event === 'shutdown') process.exit(0);
      } catch (e) {
        send({ kind: 'lifecycleAck', event: msg.event, ok: false, error: errPayload(e) });
      }
      return;
    }
    if (msg.kind === 'invoke') {
      try {
        const fn = mod.commands?.[msg.name];
        if (!fn) throw Object.assign(new Error(`unknown command ${msg.name}`), { code: 'PLUGIN_UNKNOWN_METHOD' });
        const result = await fn(msg.args ?? {});
        send({ kind: 'invokeResult', id: msg.id, ok: true, result: result ?? null });
      } catch (e) {
        send({ kind: 'invokeResult', id: msg.id, ok: false, error: errPayload(e) });
      }
      return;
    }
    if (msg.kind === 'nodeEval') {
      try {
        const fn = mod.nodes?.[msg.request.type];
        if (!fn) throw Object.assign(new Error(`no evaluator for node ${msg.request.type}`), { code: 'PLUGIN_NODE_UNAVAILABLE' });
        const result = await fn(msg.request);
        send({ kind: 'invokeResult', id: msg.id, ok: true, result: result ?? { outputs: {} } });
      } catch (e) {
        send({ kind: 'invokeResult', id: msg.id, ok: false, error: errPayload(e) });
      }
    }
  } catch (e) {
    process.stderr.write(`bootstrap dispatch error: ${e instanceof Error ? e.message : String(e)}\n`);
  }
});

try {
  await loadModule();
  send({ kind: 'ready', pluginId, protocolVersion: 1 });
} catch (e) {
  process.stderr.write(`plugin load failed: ${e instanceof Error ? e.message : String(e)}\n`);
  process.exit(3);
}
