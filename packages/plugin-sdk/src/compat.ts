// M27 compatibility checker: SDK range + host capability availability.
// Incompatible plugins are explicitly rejected with reasons; missing
// optional host features degrade safely (features disabled, plugin still
// loads) and are always reported — never silently half-working.
import { SDK_VERSION } from './api.js';
import type { PluginManifest } from './manifest.js';
import { satisfiesRange } from './semver.js';

export interface HostCapabilities {
  sdkVersion: string;
  /** Host feature flags, e.g. { 'preview': true, 'scriptNodes': true }. */
  features: Record<string, boolean>;
}

export const DEFAULT_HOST_CAPABILITIES: HostCapabilities = {
  sdkVersion: SDK_VERSION,
  features: { scriptNodes: true, preview: true, panels: true, assetImport: true, diagnostics: true },
};

export interface CompatibilityResult {
  status: 'compatible' | 'degraded' | 'incompatible';
  /** Blocking reasons (incompatible) or degradation notes (degraded). */
  reasons: string[];
  /** Features disabled under degradation. */
  disabledFeatures: string[];
}

export function checkCompatibility(manifest: PluginManifest, host: HostCapabilities = DEFAULT_HOST_CAPABILITIES): CompatibilityResult {
  const reasons: string[] = [];
  const disabledFeatures: string[] = [];
  if (!satisfiesRange(host.sdkVersion, manifest.sdk)) {
    return {
      status: 'incompatible',
      reasons: [`plugin requires SDK ${manifest.sdk}, host provides ${host.sdkVersion}`],
      disabledFeatures: [],
    };
  }
  const declared = new Set(manifest.permissions.map((p) => p.id));
  if ((manifest.scriptNodes?.length ?? 0) > 0 && host.features['scriptNodes'] !== true) {
    disabledFeatures.push('scriptNodes');
    reasons.push('host does not provide script node registration; plugin nodes are disabled');
  }
  if (declared.has('preview.run') && host.features['preview'] !== true) {
    disabledFeatures.push('preview');
    reasons.push('host does not provide preview sessions; preview.run will return SERVICE_UNAVAILABLE');
  }
  if ((manifest.panels?.length ?? 0) > 0 && host.features['panels'] !== true) {
    disabledFeatures.push('panels');
    reasons.push('host does not render plugin panels; panel descriptors are stored but not shown');
  }
  if (declared.has('assets.import') && host.features['assetImport'] !== true) {
    disabledFeatures.push('assetImport');
    reasons.push('host does not provide asset import; assets.import will return SERVICE_UNAVAILABLE');
  }
  return {
    status: disabledFeatures.length > 0 ? 'degraded' : 'compatible',
    reasons,
    disabledFeatures,
  };
}
