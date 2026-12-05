// M27 sandbox module guard (runs in Node's module-customization thread).
// Defense in depth alongside `node --permission`: plugins may only import
// a small allowlist of pure builtins and files inside their own plugin
// directory. Network, filesystem, process, worker and vm specifiers are
// blocked at resolution time. This is process+runtime isolation, not a
// kernel sandbox (that is M29 territory) — the host report states this.
const ALLOWED_BUILTINS = new Set([
  'node:events', 'node:util', 'node:buffer', 'node:stream', 'node:url',
  'node:path', 'node:crypto', 'node:timers', 'node:assert',
  'node:string_decoder', 'node:querystring',
]);
const pluginDir = process.env.AETHER_PLUGIN_DIR ?? '';
const bootstrapDir = process.env.AETHER_BOOTSTRAP_DIR ?? '';

function isInside(fileUrl) {
  let p;
  try { p = decodeURIComponent(new URL(fileUrl).pathname); } catch { return false; }
  return (pluginDir && p.startsWith(pluginDir)) || (bootstrapDir && p.startsWith(bootstrapDir));
}

export async function resolve(specifier, context, nextResolve) {
  if (specifier.startsWith('node:')) {
    if (ALLOWED_BUILTINS.has(specifier)) return nextResolve(specifier, context);
    throw new Error(`PLUGIN_SANDBOX_DENIED: builtin ${specifier} is not available to plugins`);
  }
  if (specifier.startsWith('data:') || specifier.startsWith('http:') || specifier.startsWith('https:')) {
    throw new Error(`PLUGIN_SANDBOX_DENIED: specifier ${specifier.slice(0, 32)} is not available to plugins`);
  }
  if (!specifier.startsWith('.') && !specifier.startsWith('/') && !specifier.startsWith('file:')) {
    throw new Error(`PLUGIN_SANDBOX_DENIED: bare specifier ${specifier} is not available to plugins (bundle dependencies into the plugin)`);
  }
  const resolved = await nextResolve(specifier, context);
  if (resolved.url.startsWith('file:') && !isInside(resolved.url)) {
    throw new Error(`PLUGIN_SANDBOX_DENIED: import escapes the plugin directory: ${specifier}`);
  }
  return resolved;
}
