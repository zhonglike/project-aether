// M13 fix planning + explanation layer.
//
// Planning is pure: it turns selected diagnostic issues into ONE M0
// transaction draft. Execution happens only through the M0 pipeline
// (editor submitTransaction / CommandExecutor) after explicit user
// authorization — diagnostics itself never submits anything.
//
// Safety rules (review #10):
// - stale diagnosis (scene revision or object version moved) -> reject
// - locked / missing objects -> reject that issue, never bypass M0
// - same-object fixes merge; rebuilds supersede position fixes
// - the resulting draft is a single atomic transaction: M0 rolls the
//   whole batch back if any command is rejected

import type { SceneData, Vec3 } from './scene.js';
import { SceneGeometry, objectVersionOf, type DiagnosticIssue, type DiagnosticReport, type FixCommandDraft } from './diagnostics.js';

export type FixRejectCode =
  | 'STALE_DIAGNOSIS'
  | 'STALE_OBJECT'
  | 'OBJECT_MISSING'
  | 'LOCKED'
  | 'NOT_AUTO_FIXABLE'
  | 'UNKNOWN_ISSUE';

export interface BatchFixPlan {
  ok: boolean;
  /** Single-transaction command draft (empty when nothing accepted). */
  commands: FixCommandDraft[];
  accepted: string[];
  rejected: { issueId: string; code: FixRejectCode; reason: string }[];
  notes: string[];
  sceneRevision: number;
}

/**
 * Plan a batch fix for the selected issues against the CURRENT scene.
 * Pure: no submission, no mutation. The caller executes `commands` as
 * one M0 transaction after explicit user authorization.
 */
export function planBatchFix(
  report: DiagnosticReport,
  selectedIssueIds: string[],
  scene: SceneData,
  currentRevision: number,
): BatchFixPlan {
  const rejected: BatchFixPlan['rejected'] = [];
  const notes: string[] = [];
  if (report.sceneRevision !== currentRevision) {
    return {
      ok: false, commands: [], accepted: [],
      rejected: selectedIssueIds.map((issueId) => ({
        issueId, code: 'STALE_DIAGNOSIS' as const,
        reason: `diagnosis bound to revision ${report.sceneRevision}, scene is at ${currentRevision}; re-run detection`,
      })),
      notes: ['stale diagnosis: re-run detection before fixing'],
      sceneRevision: currentRevision,
    };
  }
  const byId = new Map(report.issues.map((i) => [i.issueId, i]));
  const acceptedIssues: DiagnosticIssue[] = [];
  for (const issueId of selectedIssueIds) {
    const issue = byId.get(issueId);
    if (!issue) {
      rejected.push({ issueId, code: 'UNKNOWN_ISSUE', reason: 'issue not in this diagnostic report' });
      continue;
    }
    const entity = scene.entities[issue.objectId];
    if (!entity) {
      rejected.push({ issueId, code: 'OBJECT_MISSING', reason: `object ${issue.objectId} no longer exists` });
      continue;
    }
    // Object-version staleness (revision equality normally implies this,
    // but a same-revision scene swap must not slip through).
    if (objectVersionOf(entity) !== issue.objectVersion) {
      rejected.push({ issueId, code: 'STALE_OBJECT', reason: `object ${issue.objectId} changed since detection; re-run detection` });
      continue;
    }
    if (entity.locked === true) {
      rejected.push({ issueId, code: 'LOCKED', reason: `object ${issue.objectId} is locked; unlock it before fixing (M0 would reject the batch)` });
      continue;
    }
    if (!issue.fix.autoFixable) {
      rejected.push({ issueId, code: 'NOT_AUTO_FIXABLE', reason: issue.fix.reason ?? 'no automatic fix for this issue' });
      continue;
    }
    acceptedIssues.push(issue);
  }

  // Merge per object: rebuild fixes supersede position fixes; multiple
  // position fixes compose into one target (Y from float/bury fix,
  // XZ from bounds clamp).
  const commands: FixCommandDraft[] = [];
  const accepted: string[] = [];
  const byObject = new Map<string, DiagnosticIssue[]>();
  for (const issue of acceptedIssues) {
    const list = byObject.get(issue.objectId) ?? [];
    list.push(issue);
    byObject.set(issue.objectId, list);
  }
  const geo = new SceneGeometry(scene);
  const objectIds = [...byObject.keys()].sort();
  for (const objectId of objectIds) {
    const list = byObject.get(objectId)!;
    const rebuilds = list.filter((i) => i.fix.kind === 'rebuildBuilding' || i.fix.kind === 'rebuildBridge' || i.fix.kind === 'connectRoads');
    const positions = list.filter((i) => i.fix.kind === 'setPosition' || i.fix.kind === 'clampToBounds');
    if (rebuilds.length > 0) {
      // One rebuild per object (first wins; identical rebuilds dedupe).
      const rebuild = rebuilds[0]!;
      commands.push(...rebuild.fix.commands);
      accepted.push(rebuild.issueId);
      for (const extra of rebuilds.slice(1)) {
        accepted.push(extra.issueId);
        notes.push(`${extra.issueId}: covered by rebuild fix of ${rebuild.issueId} on ${objectId}`);
      }
      for (const p of positions) {
        accepted.push(p.issueId);
        notes.push(`${p.issueId}: position fix superseded by rebuild on ${objectId}`);
      }
      continue;
    }
    if (positions.length > 0) {
      // Fixes carrying their own commands but no targetPosition (e.g. the
      // nav patrol-point rewrite) must pass through verbatim: rebuilding
      // them as a Transform move would silently drop the real fix.
      const verbatim = positions.filter((p) => !p.fix.targetPosition && p.fix.commands.length > 0);
      const mergeable = positions.filter((p) => p.fix.targetPosition);
      for (const p of verbatim) {
        commands.push(...p.fix.commands);
        accepted.push(p.issueId);
      }
      if (mergeable.length > 0) {
        const entity = scene.entities[objectId]!;
        const current = geo.worldPosition(objectId);
        const merged: Vec3 = { ...current };
        for (const p of mergeable) {
          const t = p.fix.targetPosition!;
          if (p.type === 'FLOATING' || p.type === 'BURIED') merged.y = t.y;
          else if (p.type === 'OUT_OF_BOUNDS') { merged.x = t.x; merged.z = t.z; }
          // M32 QA position fixes (collision separation, nav relocation,
          // spawn safety) carry a full target position.
          else { merged.x = t.x; merged.y = t.y; merged.z = t.z; }
        }
        const local = geo.worldToParentLocal(objectId, merged);
        const t = entity.components['Transform'] ?? {};
        const rot = (t['rotation'] ?? { x: 0, y: 0, z: 0 }) as Vec3;
        const scale = (t['scale'] ?? { x: 1, y: 1, z: 1 }) as Vec3;
        commands.push({
          type: 'component.set',
          params: { entityId: objectId, componentType: 'Transform', fields: { position: local, rotation: rot, scale } },
        });
        for (const p of mergeable) accepted.push(p.issueId);
        if (mergeable.length > 1) notes.push(`${objectId}: ${mergeable.length} position fixes merged into one command`);
      }
    }
  }
  return { ok: accepted.length > 0, commands, accepted, rejected, notes, sceneRevision: currentRevision };
}

// ---- explanation layer ---------------------------------------------------------

export const M13_LLM_EXPLANATION_STATUS = 'PARTIALLY VERIFIED' as const;

/**
 * Numbers an explanation may cite: measured values, thresholds and the
 * issue position. Anything else is invented geometry and must be rejected
 * (applies to template output and to any future LLM output alike).
 */
export function allowedExplanationNumbers(issue: DiagnosticIssue): number[] {
  const out: number[] = [];
  for (const v of Object.values(issue.measured)) out.push(v);
  for (const v of Object.values(issue.threshold)) out.push(v);
  out.push(issue.position.x, issue.position.y, issue.position.z);
  out.push(issue.extent.min.x, issue.extent.min.y, issue.extent.min.z);
  out.push(issue.extent.max.x, issue.extent.max.y, issue.extent.max.z);
  return out;
}

/** Validate that every number in `text` traces to the issue's evidence. */
export function validateExplanationNumbers(text: string, issue: DiagnosticIssue): { ok: boolean; invented: number[] } {
  const allowed = allowedExplanationNumbers(issue);
  const found = [...text.matchAll(/-?\d+(?:\.\d+)?/g)].map((m) => Number(m[0]));
  const invented = found.filter((n) => !allowed.some((a) => Math.abs(a - n) < 0.005 || Math.abs(Math.round(a * 100) / 100 - n) < 0.005));
  return { ok: invented.length === 0, invented };
}

export interface DiagnosticExplainer {
  readonly kind: 'template' | 'llm';
  explain(issue: DiagnosticIssue): string;
}

function fmt(n: number): string { return n.toFixed(2); }

/** Deterministic template explainer: cites measured fields only. */
export class TemplateExplainer implements DiagnosticExplainer {
  readonly kind = 'template' as const;
  explain(issue: DiagnosticIssue): string {
    const m = issue.measured;
    const p = issue.position;
    const where = `位置 (${fmt(p.x)}, ${fmt(p.y)}, ${fmt(p.z)})`;
    switch (issue.type) {
      case 'FLOATING':
        return `对象 ${issue.objectId} 悬空：底面高度 ${fmt(m['bottom'] ?? 0)}，支撑面高度 ${fmt(m['supportHeight'] ?? 0)}，间隙 ${fmt(m['gap'] ?? 0)}m 超过阈值 ${fmt(issue.threshold['floatGap'] ?? 0)}m。${where}。修复建议：${issue.fix.description}。`;
      case 'BURIED':
        return `对象 ${issue.objectId} 穿地：地形最大穿插 ${fmt(m['maxPenetration'] ?? 0)}m，穿插采样占比 ${fmt(m['penetratingFraction'] ?? 0)}，允许沉入 ${fmt(issue.threshold['allowedSink'] ?? 0)}m。${where}。修复建议：${issue.fix.description}。`;
      case 'ROAD_DISCONNECTED':
        return `路网断连：${issue.objectId} 所在路网分量与主路网最近间隙 ${fmt(m['gapDistance'] ?? 0)}m，坡度 ${fmt(m['grade'] ?? 0)}。${where}。修复建议：${issue.fix.description}。`;
      case 'BRIDGE_DISCONNECTED':
        return `桥梁 ${issue.objectId} 端点未连接：距最近道路 ${fmt(m['distance'] ?? 0)}m，容差 ${fmt(issue.threshold['bridgeConnectTol'] ?? 0)}m。${where}。修复建议：${issue.fix.description}。`;
      case 'BRIDGE_END_FLOATING':
        return `桥梁 ${issue.objectId} 端点悬空：桥面 ${fmt(m['deckHeight'] ?? 0)}，端点地形 ${fmt(m['ground'] ?? 0)}，落差 ${fmt(m['drop'] ?? 0)}m 超过 ${fmt(issue.threshold['bridgeEndMaxDrop'] ?? 0)}m。${where}。修复建议：${issue.fix.description}。`;
      case 'BRIDGE_END_BURIED':
        return `桥梁 ${issue.objectId} 端点被埋：地形 ${fmt(m['ground'] ?? 0)} 高于桥面 ${fmt(m['deckHeight'] ?? 0)}。${where}。修复建议：${issue.fix.description}。`;
      case 'BRIDGE_BURIED':
        return `桥梁 ${issue.objectId} 跨中被地形侵入：最高地形 ${fmt(m['maxTerrain'] ?? 0)}，桥面 ${fmt(m['deckHeight'] ?? 0)}。${where}。修复建议：${issue.fix.description}。`;
      case 'OUT_OF_BOUNDS':
        return `对象 ${issue.objectId} 越界：超出场景边界 ${fmt(m['overflow'] ?? 0)}m。${where}。修复建议：${issue.fix.description}。`;
      default:
        return `对象 ${issue.objectId} 存在 ${issue.type} 问题。${where}。修复建议：${issue.fix.description}。`;
    }
  }
}

/**
 * LLM explanation adapter boundary. Without owner-provided credentials
 * this layer is PARTIALLY VERIFIED and refuses to fabricate text: the
 * template explainer remains the verified path. When credentials
 * arrive, the adapter must validate output with
 * validateExplanationNumbers before showing it.
 */
export class LlmExplainer implements DiagnosticExplainer {
  readonly kind = 'llm' as const;
  readonly status = M13_LLM_EXPLANATION_STATUS;
  constructor(private credentials?: { apiKey: string }) {}
  explain(_issue: DiagnosticIssue): string {
    if (!this.credentials) {
      throw new Error('LLM explanation requires owner credentials (PARTIALLY VERIFIED); use TemplateExplainer');
    }
    throw new Error('LLM explanation provider not wired (PARTIALLY VERIFIED)');
  }
}

export const templateExplainer = new TemplateExplainer();
