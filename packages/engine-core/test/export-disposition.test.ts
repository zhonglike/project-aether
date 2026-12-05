// FID-03 export disposition verification (review #23): severity and
// exportDisposition are separate axes; core blocks are not waivable;
// waivers are audited; stale reports are rejected by binding validation.
import { describe, it, expect } from 'vitest';
import {
  emptyScene, createGrid, computeExportDisposition, validateDispositionReport,
  formatBlockingReasons, exportRuleById, EXPORT_DISPOSITION_RULES, EXPORT_RULES_VERSION,
  type SceneData, type EntityData,
} from '../src/index.js';

const T = (x: number, y: number, z: number) => ({ position: { x, y, z }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } });

function entity(id: string, components: EntityData['components']): EntityData {
  return { id, name: id, parentId: null, tags: [], components } as EntityData;
}

function flatScene(entities: EntityData[]): SceneData {
  const scene = emptyScene('fid03-test', 'FID03');
  scene.terrain.grid = createGrid(65, 65, 2, -64, -64, 0);
  for (const e of entities) scene.entities[e.id] = e;
  return scene;
}

const spawn = () => entity('spawn', { Transform: T(0, 0, 0), PlayerStart: { yaw: 0 } });
const box = (id: string, x: number, y: number, z: number) => entity(id, {
  Transform: T(x, y, z),
  Collider: { shape: 'box', size: { x: 1, y: 1, z: 1 }, isTrigger: false },
  MeshRenderer: { mesh: { assetId: '' }, primitive: 'box', material: 'default' },
});
const NOW = () => '2026-12-05T00:00:00.000Z';

describe('FID-03 export disposition registry', () => {
  it('FID03-T01: registry separates severity from disposition; core blocks are license/security/structure/compile/resource/quality', () => {
    const core = EXPORT_DISPOSITION_RULES.filter((r) => r.core);
    expect(core.length).toBeGreaterThanOrEqual(10);
    for (const r of core) {
      expect(r.disposition).toBe('block');
      expect(r.severity).toBe('critical');
      expect(['license', 'security', 'structure', 'compile', 'resource', 'quality']).toContain(r.category);
    }
    // Severity != disposition: a warning-severity rule warns; an
    // error-severity gameplay rule blocks but is waivable.
    expect(exportRuleById('qa.FLOATING')).toMatchObject({ severity: 'warning', disposition: 'warn', core: false });
    expect(exportRuleById('qa.NAV_UNREACHABLE')).toMatchObject({ severity: 'error', disposition: 'block', core: false });
    expect(EXPORT_RULES_VERSION).toMatch(/^fid03-rules-[0-9a-f]{12}$/);
  });

  it('FID03-T02: clean scene passes with zero blocking', () => {
    const scene = flatScene([spawn(), box('a', 3, 0.5, 0)]);
    const r = computeExportDisposition({ scenes: [{ scene, sceneRevision: 7 }], commercial: true, assetIndex: [], now: NOW });
    expect(r.verdict).toBe('pass');
    expect(r.blocking).toHaveLength(0);
    expect(r.sceneBindings[0]).toMatchObject({ sceneRevision: 7 });
    expect(r.sceneBindings[0]!.qaReportHash).toBeTruthy();
    expect(r.sceneBindings[0]!.m13ResultHash).toBeTruthy();
  });

  it('FID03-T03: block path — quest target missing blocks with location; warn path — floating only warns', () => {
    const scene = flatScene([
      spawn(),
      entity('q1', { Transform: T(0, 0, 5), Quest: { questId: 'q', title: 'Q', objectiveKind: 'collect', targetId: 'ghost-item', count: 1, rewardItemId: '' } }),
      box('floater', 5, 6, 5),
    ]);
    const r = computeExportDisposition({ scenes: [{ scene, sceneRevision: 1 }], commercial: false, assetIndex: [], now: NOW });
    expect(r.verdict).toBe('blocked');
    const block = r.blocking.find((f) => f.ruleId === 'qa.FLOW_QUEST_TARGET_MISSING');
    expect(block).toBeTruthy();
    expect(block!.objectId).toBe('q1');
    expect(block!.position).toBeTruthy();
    expect(block!.objectVersion).toBeTruthy();
    expect(r.warnings.some((f) => f.ruleId === 'qa.FLOATING')).toBe(true);
    const lines = formatBlockingReasons(r);
    expect(lines.some((l) => l.includes('qa.FLOW_QUEST_TARGET_MISSING') && l.includes('q1'))).toBe(true);
  });

  it('FID03-T04: core block — missing asset reference blocks commercial and non-commercial; waiver rejected', () => {
    const scene = flatScene([
      spawn(),
      entity('mesh1', { Transform: T(2, 0.5, 0), MeshRenderer: { mesh: { assetId: 'nope-asset' }, primitive: '', material: 'default' } }),
    ]);
    const waiver = { ruleId: 'qa.ASSET_REF_MISSING', operator: 'owner', reason: 'ship it anyway', at: NOW() };
    const r = computeExportDisposition({ scenes: [{ scene, sceneRevision: 1 }], commercial: false, assetIndex: [], waivers: [waiver], now: NOW });
    expect(r.verdict).toBe('blocked');
    expect(r.blocking.some((f) => f.ruleId === 'qa.ASSET_REF_MISSING' && f.core)).toBe(true);
    expect(r.waiversApplied).toHaveLength(0);
    expect(r.waiversRejected[0]!.reason).toContain('core rule');
  });

  it('FID03-T05: waiver audit — non-core block waived with operator/reason/time; export passes; waiver without reason rejected', () => {
    const scene = flatScene([
      spawn(),
      entity('q1', { Transform: T(0, 0, 5), Quest: { questId: 'q', title: 'Q', objectiveKind: 'collect', targetId: 'ghost-item', count: 1, rewardItemId: '' } }),
    ]);
    const good = { ruleId: 'qa.FLOW_QUEST_TARGET_MISSING', operator: 'zhonglike', reason: 'quest is decorative in demo build', at: NOW() };
    const r = computeExportDisposition({ scenes: [{ scene, sceneRevision: 2 }], commercial: true, assetIndex: [], waivers: [good], now: NOW });
    expect(r.verdict).toBe('pass');
    expect(r.waiversApplied).toEqual([good]);
    const f = r.findings.find((x) => x.ruleId === 'qa.FLOW_QUEST_TARGET_MISSING');
    expect(f!.waived).toBe(true);
    expect(f!.waiver).toMatchObject({ operator: 'zhonglike', reason: 'quest is decorative in demo build', at: NOW() });

    const bad = { ruleId: 'qa.FLOW_QUEST_TARGET_MISSING', operator: 'zhonglike', reason: '  ', at: NOW() };
    const r2 = computeExportDisposition({ scenes: [{ scene, sceneRevision: 2 }], commercial: true, assetIndex: [], waivers: [bad], now: NOW });
    expect(r2.verdict).toBe('blocked');
    expect(r2.waiversRejected[0]!.reason).toContain('operator and reason');
  });

  it('FID03-T06: issue-scoped waiver waives only the named finding', () => {
    const scene = flatScene([
      spawn(),
      entity('q1', { Transform: T(0, 0, 5), Quest: { questId: 'q1', title: 'Q1', objectiveKind: 'collect', targetId: 'ghost-a', count: 1, rewardItemId: '' } }),
      entity('q2', { Transform: T(3, 0, 5), Quest: { questId: 'q2', title: 'Q2', objectiveKind: 'collect', targetId: 'ghost-b', count: 1, rewardItemId: '' } }),
    ]);
    const probe = computeExportDisposition({ scenes: [{ scene, sceneRevision: 1 }], commercial: false, assetIndex: [], now: NOW });
    const targets = probe.blocking.filter((f) => f.ruleId === 'qa.FLOW_QUEST_TARGET_MISSING');
    expect(targets.length).toBe(2);
    const r = computeExportDisposition({
      scenes: [{ scene, sceneRevision: 1 }], commercial: false, assetIndex: [], now: NOW,
      waivers: [{ ruleId: 'qa.FLOW_QUEST_TARGET_MISSING', issueId: targets[0]!.issueId, operator: 'op', reason: 'one is intentional', at: NOW() }],
    });
    expect(r.verdict).toBe('blocked');
    expect(r.blocking.filter((f) => f.ruleId === 'qa.FLOW_QUEST_TARGET_MISSING')).toHaveLength(1);
  });

  it('FID03-T07: synthetic core findings — compile failure, license, quality, hash mismatch, unloadable structure', () => {
    const scene = flatScene([spawn(), box('a', 3, 0.5, 0)]);
    const broken = flatScene([spawn()]);
    (broken as unknown as Record<string, unknown>)['entities'] = { bad: { id: 'bad' } }; // missing components -> unloadable
    const r = computeExportDisposition({
      scenes: [{ scene, sceneRevision: 1 }, { scene: broken, sceneRevision: 1 }],
      commercial: true, assetIndex: [], now: NOW,
      compileDiagnostics: [{ graphId: 'g1', diagnostics: [{ severity: 'error', code: 'TYPE_MISMATCH', message: 'number into string port', nodeId: 'n7' }, { severity: 'warning', message: 'unreachable node' }] }],
      licenseBlocked: [{ assetId: 'a1', name: 'nc-tree', reasons: ['CC-BY-NC'] }],
      qualityFailures: [{ assetId: 'a2', name: 'badmesh', errors: ['non-manifold edge'] }],
      assetHashMismatches: [{ assetId: 'a3', expected: 'a'.repeat(64), actual: 'b'.repeat(64) }],
      missingAssets: [{ assetId: 'a4', referencedBy: ['a'] }],
    });
    expect(r.verdict).toBe('blocked');
    const ids = new Set(r.blocking.map((f) => f.ruleId));
    for (const id of ['compile.graph-failure', 'license.noncompliant', 'quality.m36-mandatory', 'security.asset-hash-mismatch', 'resource.missing-asset', 'structure.scene-unloadable']) {
      expect(ids.has(id), id).toBe(true);
    }
    // Warning-severity compile diagnostics do not block.
    expect(r.findings.filter((f) => f.ruleId === 'compile.graph-failure')).toHaveLength(1);
  });

  it('FID03-T08: commercialOnly license rule warns on non-commercial export', () => {
    const scene = flatScene([spawn(), box('a', 3, 0.5, 0)]);
    const r = computeExportDisposition({
      scenes: [{ scene, sceneRevision: 1 }], commercial: false, assetIndex: [], now: NOW,
      licenseBlocked: [{ assetId: 'a1', name: 'nc-tree', reasons: ['CC-BY-NC'] }],
    });
    expect(r.verdict).toBe('pass');
    expect(r.warnings.some((f) => f.ruleId === 'license.noncompliant')).toBe(true);
  });

  it('FID03-T09: stale report rejection — scene change, revision change, rule-version change, tampered hash', () => {
    const scene = flatScene([spawn(), box('a', 3, 0.5, 0)]);
    const r = computeExportDisposition({ scenes: [{ scene, sceneRevision: 5 }], commercial: true, assetIndex: [], now: NOW });
    expect(validateDispositionReport(r, { scenes: [{ scene, sceneRevision: 5 }], commercial: true }).ok).toBe(true);

    const moved = flatScene([spawn(), box('a', 4, 0.5, 0)]);
    const v1 = validateDispositionReport(r, { scenes: [{ scene: moved, sceneRevision: 5 }], commercial: true });
    expect(v1.ok).toBe(false);
    expect(v1.reasons.join(' ')).toContain('content changed');

    const v2 = validateDispositionReport(r, { scenes: [{ scene, sceneRevision: 6 }], commercial: true });
    expect(v2.ok).toBe(false);
    expect(v2.reasons.join(' ')).toContain('revision');

    const v3 = validateDispositionReport({ ...r, rulesVersion: 'fid03-rules-000000000000' }, { scenes: [{ scene, sceneRevision: 5 }], commercial: true });
    expect(v3.ok).toBe(false);
    expect(v3.reasons.join(' ')).toContain('rule version');

    const v4 = validateDispositionReport({ ...r, verdict: 'blocked' }, { scenes: [{ scene, sceneRevision: 5 }], commercial: true });
    expect(v4.ok).toBe(false);
    expect(v4.reasons.join(' ')).toContain('report hash');
  });

  it('FID03-T10: deterministic — same inputs produce identical report hash (timestamps excluded)', () => {
    const scene = flatScene([spawn(), box('f', 5, 6, 5)]);
    const a = computeExportDisposition({ scenes: [{ scene, sceneRevision: 1 }], commercial: true, assetIndex: [], now: () => '2026-01-01T00:00:00.000Z' });
    const b = computeExportDisposition({ scenes: [{ scene, sceneRevision: 1 }], commercial: true, assetIndex: [], now: () => '2026-06-01T00:00:00.000Z' });
    expect(a.reportHash).toBe(b.reportHash);
    expect(a.computedAt).not.toBe(b.computedAt);
  });
});
