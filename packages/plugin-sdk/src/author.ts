// Author-side helpers for plugin developers. definePlugin is a typed
// identity function: it gives authors compile-time checking of the module
// shape the sandbox bootstrap expects, without any runtime magic.
import type { PluginModule } from './api.js';
import type { PluginManifest } from './manifest.js';

export function definePlugin(mod: PluginModule): PluginModule {
  if (typeof mod.activate !== 'function') {
    throw new Error('plugin module must export activate(api)');
  }
  return mod;
}

/** Manifest fields an author writes; format/formatVersion are filled by the packer. */
export type ManifestDraft = Omit<PluginManifest, 'format' | 'formatVersion' | 'extra'>;

export function manifestDraft(draft: ManifestDraft): Record<string, unknown> {
  return { format: 'aether-plugin', formatVersion: 1, ...draft };
}
