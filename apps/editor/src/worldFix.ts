// M3 one-click fix command builder (TD-013): every fix is a list of M0
// commands submitted as ONE transaction by the caller (WorldPanel / tests),
// so a failed rebuild rolls back and one Undo restores the pre-fix state.
import type { AuditIssue, SceneData } from '@aether/engine-core';

export interface FixCommand { type: string; params: Record<string, unknown> }

interface Pt { x: number; z: number }

function roadSamples(scene: SceneData): Pt[] {
  // Road geometry lives in component world coordinates (Transform = anchor).
  const out: Pt[] = [];
  for (const e of Object.values(scene.entities)) {
    const road = e.components['Road'];
    if (!road) continue;
    const pts = (road['points'] ?? []) as Pt[];
    for (let i = 0; i + 1 < pts.length; i++) {
      const a = pts[i]!, b = pts[i + 1]!;
      const len = Math.hypot(b.x - a.x, b.z - a.z);
      const steps = Math.max(1, Math.ceil(len));
      for (let s = 0; s <= steps; s++) out.push({ x: a.x + ((b.x - a.x) * s) / steps, z: a.z + ((b.z - a.z) * s) / steps });
    }
    if (pts.length === 1) out.push({ x: pts[0]!.x, z: pts[0]!.z });
  }
  return out;
}

function nearest(samples: Pt[], p: Pt, maxDist: number): Pt {
  let best = p; let bestD = maxDist;
  for (const s of samples) {
    const d = Math.hypot(s.x - p.x, s.z - p.z);
    if (d < bestD) { bestD = d; best = s; }
  }
  return best;
}

/** Build the fix transaction for an audit issue; null = no automatic fix. */
export function buildFixCommands(issue: AuditIssue, scene: SceneData): FixCommand[] | null {
  const e = scene.entities[issue.objectId];
  if (!e) return null;
  if (e.components['Road'] && (issue.type === 'ROAD_PIERCED' || issue.type === 'ROAD_STEEP' || issue.type === 'ROAD_TILT')) {
    const road = e.components['Road'];
    return [
      { type: 'entity.delete', params: { entityId: e.id } },
      { type: 'world.buildRoad', params: { entityId: e.id, points: road['points'], width: road['width'], surface: road['surface'] } },
    ];
  }
  if (e.components['River']) {
    const river = e.components['River'];
    return [
      { type: 'entity.delete', params: { entityId: e.id } },
      { type: 'world.buildRiver', params: { entityId: e.id, points: river['points'], width: river['width'] } },
    ];
  }
  if (e.components['Bridge']) {
    const bridge = e.components['Bridge'];
    let from = bridge['from'] as Pt;
    let to = bridge['to'] as Pt;
    // Snap ends back onto the road network (repairs gizmo-move disconnects).
    const samples = roadSamples(scene);
    if (samples.length > 0) {
      from = nearest(samples, from, 40);
      to = nearest(samples, to, 40);
    }
    return [
      { type: 'entity.delete', params: { entityId: e.id } },
      { type: 'world.buildBridge', params: { entityId: e.id, from: { x: from.x, z: from.z }, to: { x: to.x, z: to.z }, width: bridge['width'] } },
    ];
  }
  if (e.components['Building']) {
    const b = e.components['Building'];
    const pos = (e.components['Transform']?.['position'] ?? { x: 0, z: 0 }) as { x: number; z: number };
    const rot = ((e.components['Transform']?.['rotation'] as { y: number } | undefined)?.y ?? 0);
    return [
      { type: 'entity.delete', params: { entityId: e.id } },
      { type: 'world.placeBuilding', params: {
        entityId: e.id, x: pos.x, z: pos.z, rotationY: rot,
        width: b['width'], depth: b['depth'], height: b['height'],
        roofStyle: b['roofStyle'], wallColor: b['wallColor'], roofColor: b['roofColor'],
      } },
    ];
  }
  const pos = (e.components['Transform']?.['position'] ?? { x: 0, z: 0 }) as { x: number; z: number };
  return [{ type: 'entity.placeOnTerrain', params: { entityId: e.id, x: pos.x, z: pos.z } }];
}
