// PBR material presets (M31 baseline; M33 adds full material assets + graph).
import * as THREE from 'three';

export interface MaterialPreset {
  name: string;
  color: string;
  metalness: number;
  roughness: number;
  emissive?: string;
  emissiveIntensity?: number;
}

export const MATERIAL_PRESETS: Record<string, MaterialPreset> = {
  default: { name: 'default', color: '#b8b8b8', metalness: 0.0, roughness: 0.85 },
  metal: { name: 'metal', color: '#d8d8dc', metalness: 1.0, roughness: 0.25 },
  gold: { name: 'gold', color: '#e8b64c', metalness: 1.0, roughness: 0.3 },
  plastic: { name: 'plastic', color: '#4a90d9', metalness: 0.0, roughness: 0.4 },
  wood: { name: 'wood', color: '#8a5a33', metalness: 0.0, roughness: 0.9 },
  stone: { name: 'stone', color: '#7a7a7a', metalness: 0.0, roughness: 0.95 },
  emissive: { name: 'emissive', color: '#222222', metalness: 0.0, roughness: 0.6, emissive: '#ff7722', emissiveIntensity: 2.0 },
  glass: { name: 'glass', color: '#cfe8ff', metalness: 0.0, roughness: 0.05 },
};

export function makeMaterial(presetName: string): THREE.MeshStandardMaterial {
  const p = MATERIAL_PRESETS[presetName] ?? MATERIAL_PRESETS['default']!;
  const mat = new THREE.MeshStandardMaterial({
    color: new THREE.Color(p.color),
    metalness: p.metalness,
    roughness: p.roughness,
  });
  if (p.emissive) {
    mat.emissive = new THREE.Color(p.emissive);
    mat.emissiveIntensity = p.emissiveIntensity ?? 1;
  }
  if (presetName === 'glass') {
    mat.transparent = true;
    mat.opacity = 0.35;
  }
  return mat;
}
