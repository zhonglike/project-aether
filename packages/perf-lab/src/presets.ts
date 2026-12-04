// M26 Perf Lab — quality presets (five tiers) shared by renderer, editor
// and benchmarks. A preset is data; applying it is the render backend's
// job. Scene persistence: settings['quality'] = { preset, custom? } via
// the M0 scene.setSetting command (never a side channel).

export type QualityPresetId = 'low' | 'medium' | 'high' | 'ultra' | 'custom';

export interface QualitySettings {
  /** Renderer pixel ratio (device pixels per CSS pixel). */
  pixelRatio: number;
  shadows: boolean;
  /** 'basic' | 'pcf' | 'pcf-soft' */
  shadowType: 'basic' | 'pcf' | 'pcf-soft';
  /** Directional shadow map edge length in texels. */
  shadowMapSize: number;
  /** Multiplier on terrain LOD switch distances (>1 keeps detail farther). */
  terrainLodDistanceScale: number;
  /** Texture anisotropy cap applied to material textures. */
  anisotropy: number;
  /** ACES tone mapping exposure. */
  toneExposure: number;
}

export const QUALITY_PRESETS: Record<Exclude<QualityPresetId, 'custom'>, QualitySettings> = {
  low: {
    pixelRatio: 0.75, shadows: false, shadowType: 'basic', shadowMapSize: 512,
    terrainLodDistanceScale: 0.6, anisotropy: 1, toneExposure: 1.1,
  },
  medium: {
    pixelRatio: 1, shadows: true, shadowType: 'pcf', shadowMapSize: 1024,
    terrainLodDistanceScale: 1, anisotropy: 4, toneExposure: 1.1,
  },
  high: {
    pixelRatio: 1.5, shadows: true, shadowType: 'pcf-soft', shadowMapSize: 2048,
    terrainLodDistanceScale: 1.6, anisotropy: 8, toneExposure: 1.1,
  },
  ultra: {
    pixelRatio: 2, shadows: true, shadowType: 'pcf-soft', shadowMapSize: 4096,
    terrainLodDistanceScale: 2.5, anisotropy: 16, toneExposure: 1.1,
  },
};

export const DEFAULT_PRESET: Exclude<QualityPresetId, 'custom'> = 'medium';

export function presetSettings(id: QualityPresetId): QualitySettings {
  return id === 'custom' ? QUALITY_PRESETS[DEFAULT_PRESET] : QUALITY_PRESETS[id];
}

export interface SceneQualitySetting {
  preset: QualityPresetId;
  custom?: QualitySettings;
}

export function resolveQuality(setting: SceneQualitySetting | undefined | null): { preset: QualityPresetId; settings: QualitySettings } {
  if (!setting) return { preset: DEFAULT_PRESET, settings: presetSettings(DEFAULT_PRESET) };
  if (setting.preset === 'custom') {
    return { preset: 'custom', settings: sanitizeQuality(setting.custom ?? presetSettings(DEFAULT_PRESET)) };
  }
  return { preset: setting.preset, settings: presetSettings(setting.preset) };
}

/** Clamp untrusted custom settings into safe ranges (scene settings are
 * user data; a malicious/huge value must not hang the renderer). */
export function sanitizeQuality(input: Partial<QualitySettings>): QualitySettings {
  const dflt = presetSettings(DEFAULT_PRESET);
  const num = (v: unknown, fallback: number, lo: number, hi: number): number =>
    typeof v === 'number' && Number.isFinite(v) ? Math.min(hi, Math.max(lo, v)) : fallback;
  const shadowSizes = [256, 512, 1024, 2048, 4096];
  const rawSize = num(input.shadowMapSize, dflt.shadowMapSize, 256, 4096);
  const shadowMapSize = shadowSizes.reduce((best, s) => (Math.abs(s - rawSize) < Math.abs(best - rawSize) ? s : best), 1024);
  return {
    pixelRatio: num(input.pixelRatio, dflt.pixelRatio, 0.25, 3),
    shadows: typeof input.shadows === 'boolean' ? input.shadows : dflt.shadows,
    shadowType: input.shadowType === 'basic' || input.shadowType === 'pcf' || input.shadowType === 'pcf-soft' ? input.shadowType : dflt.shadowType,
    shadowMapSize,
    terrainLodDistanceScale: num(input.terrainLodDistanceScale, dflt.terrainLodDistanceScale, 0.25, 4),
    anisotropy: Math.round(num(input.anisotropy, dflt.anisotropy, 1, 16)),
    toneExposure: num(input.toneExposure, dflt.toneExposure, 0.2, 3),
  };
}

export function qualityFromSceneSettings(settings: Record<string, unknown> | undefined): { preset: QualityPresetId; settings: QualitySettings } {
  const raw = settings?.['quality'] as (SceneQualitySetting & { settings?: QualitySettings }) | undefined;
  if (!raw) return resolveQuality(null);
  // Persisted form is { preset, settings } (renderer consumes settings
  // directly); { preset, custom } is also accepted.
  if (raw.settings) return { preset: raw.preset, settings: sanitizeQuality(raw.settings) };
  return resolveQuality(raw);
}
