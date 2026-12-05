// FID-03 export disposition (review #23 governance baseline).
//
// Severity and export disposition are separate axes:
// - severity (info/warning/error/critical) says how bad a finding is;
// - exportDisposition (allow/warn/block) says what export does about it.
//
// Rules are declared here, in the detector/policy registry — never in UI
// code. Core rules (license, security, structure, compile, missing
// resources, M36 mandatory quality gate) block export and can never be
// waived or disabled through the normal UI. Non-core blocking rules may
// be waived with an auditable record (operator, reason, rule ID, time).
//
// Export re-validates at export time: a disposition report is bound to
// sceneRevision + per-object versions (inside the detector reports) +
// rule version + report hash. A stale report (scene changed, rules
// changed, policy changed) is rejected and recomputed, never trusted.
//
// Policy evolution: bump EXPORT_POLICY_VERSION and let
// EXPORT_RULES_VERSION (a content hash of the registry) change with the
// registry; old reports then fail binding validation automatically.
import { diagnoseScene, sceneSnapshotHash, type DiagnosticIssue, type DiagnosticSeverity, type DiagnosticType } from './diagnostics.js';
import { diagnoseQa, type QaAssetIndexEntry } from './qa-detectors.js';
import { validateSceneData } from './serialize.js';
import { canonicalJson } from './diagnostics.js';
import { sha256Hex } from './hash.js';
import type { SceneData, Vec3 } from './scene.js';

export type ExportDisposition = 'allow' | 'warn' | 'block';
export type DispositionCategory = 'license' | 'security' | 'structure' | 'compile' | 'resource' | 'quality' | 'gameplay' | 'visual';

export interface ExportRule {
  ruleId: string;
  /** Detector issue type governed by this rule (absent for synthetic rules). */
  issueType?: DiagnosticType;
  severity: DiagnosticSeverity;
  disposition: ExportDisposition;
  /** Core rules block unconditionally: not waivable, not UI-disableable. */
  core: boolean;
  category: DispositionCategory;
  /** Disposition applies only to commercial exports; otherwise warn. */
  commercialOnly?: boolean;
  description: string;
}

export const EXPORT_POLICY_VERSION = 'fid03-policy-v1';

function qaRule(
  issueType: DiagnosticType, severity: DiagnosticSeverity, disposition: ExportDisposition,
  core: boolean, category: DispositionCategory, description: string, commercialOnly = false,
): ExportRule {
  return { ruleId: `qa.${issueType}`, issueType, severity, disposition, core, category, description, ...(commercialOnly ? { commercialOnly } : {}) };
}

export const EXPORT_DISPOSITION_RULES: ExportRule[] = [
  // ---- core blocks (never waivable) ----
  qaRule('ASSET_REF_MISSING', 'critical', 'block', true, 'resource', 'Scene references an asset that does not exist (missing resource).'),
  qaRule('ASSET_LICENSE_BLOCKED', 'critical', 'block', true, 'license', 'Asset license does not permit commercial export (non-compliant or unknown).', true),
  { ruleId: 'compile.graph-failure', severity: 'critical', disposition: 'block', core: true, category: 'compile', description: 'A script graph fails to compile (error-severity compile diagnostic).' },
  { ruleId: 'resource.missing-asset', severity: 'critical', disposition: 'block', core: true, category: 'resource', description: 'Dependency closure references a missing asset.' },
  { ruleId: 'resource.missing-graph', severity: 'critical', disposition: 'block', core: true, category: 'resource', description: 'Dependency closure references a missing script graph.' },
  { ruleId: 'resource.missing-scene', severity: 'critical', disposition: 'block', core: true, category: 'resource', description: 'Dependency closure references a missing scene (switch target).' },
  { ruleId: 'structure.scene-unloadable', severity: 'critical', disposition: 'block', core: true, category: 'structure', description: 'Scene data fails structural validation and cannot be loaded.' },
  { ruleId: 'license.noncompliant', severity: 'critical', disposition: 'block', core: true, category: 'license', description: 'Export license gate blocks an asset for commercial export.', commercialOnly: true },
  { ruleId: 'quality.m36-mandatory', severity: 'critical', disposition: 'block', core: true, category: 'quality', description: 'M36 mandatory geometry quality gate violation.' },
  { ruleId: 'security.asset-hash-mismatch', severity: 'critical', disposition: 'block', core: true, category: 'security', description: 'Asset content hash does not match the registered hash (build-integrity failure).' },
  // ---- gameplay blocks (waivable, audited) ----
  qaRule('FLOW_QUEST_TARGET_MISSING', 'error', 'block', false, 'gameplay', 'Quest objective target does not exist; quest can never complete.'),
  qaRule('FLOW_QUEST_CYCLE', 'error', 'block', false, 'gameplay', 'Quest dependency cycle or self-reward loop.'),
  qaRule('FLOW_SWITCH_TARGET_MISSING', 'error', 'block', false, 'gameplay', 'Scene-switch target does not exist.'),
  qaRule('FLOW_INTERACT_TARGET_MISSING', 'error', 'block', false, 'gameplay', 'Interactable target does not exist.'),
  qaRule('NAV_UNREACHABLE', 'error', 'block', false, 'gameplay', 'A required point of interest is unreachable from PlayerStart.'),
  qaRule('RUNTIME_SPAWN_BLOCKED', 'error', 'block', false, 'gameplay', 'Player spawn is blocked or embedded in geometry.'),
  qaRule('ROAD_DISCONNECTED', 'error', 'block', false, 'gameplay', 'Road network has disconnected components.'),
  qaRule('BRIDGE_DISCONNECTED', 'error', 'block', false, 'gameplay', 'Bridge does not connect its two banks.'),
  // ---- warnings (export proceeds, findings stay visible) ----
  qaRule('RUNTIME_SPAWN_UNSAFE', 'warning', 'warn', false, 'gameplay', 'Spawn point is risky (long fall or water) but playable.'),
  qaRule('COLLISION_INTERPENETRATION', 'warning', 'warn', false, 'visual', 'Objects interpenetrate beyond tolerance.'),
  qaRule('UI_BINDING_MISSING', 'warning', 'warn', false, 'visual', 'UI binding target missing.'),
  qaRule('UI_TEXT_OVERFLOW', 'warning', 'warn', false, 'visual', 'HUD text may overflow its budget.'),
  qaRule('UI_DUPLICATE_ID', 'warning', 'warn', false, 'visual', 'Duplicate UI/quest identifier.'),
  qaRule('FLOATING', 'warning', 'warn', false, 'visual', 'Object floats above its support.'),
  qaRule('BURIED', 'warning', 'warn', false, 'visual', 'Object is buried below terrain.'),
  qaRule('OUT_OF_BOUNDS', 'warning', 'warn', false, 'visual', 'Object lies outside scene bounds.'),
  qaRule('BRIDGE_END_FLOATING', 'warning', 'warn', false, 'visual', 'Bridge end floats above ground.'),
  qaRule('BRIDGE_END_BURIED', 'warning', 'warn', false, 'visual', 'Bridge end is buried.'),
  qaRule('BRIDGE_BURIED', 'warning', 'warn', false, 'visual', 'Bridge deck is buried mid-span.'),
];

/** Content-derived rule version: any registry change invalidates old reports. */
export const EXPORT_RULES_VERSION = 'fid03-rules-' + sha256Hex(canonicalJson(EXPORT_DISPOSITION_RULES)).slice(0, 12);

const RULE_BY_ID = new Map(EXPORT_DISPOSITION_RULES.map((r) => [r.ruleId, r]));
const RULE_BY_TYPE = new Map(EXPORT_DISPOSITION_RULES.filter((r) => r.issueType).map((r) => [r.issueType!, r]));

export function exportRuleById(ruleId: string): ExportRule | undefined { return RULE_BY_ID.get(ruleId); }

/** Rule governing a detector issue. Unknown types default to warn (never silent allow). */
export function ruleForIssue(issue: DiagnosticIssue): ExportRule {
  return RULE_BY_TYPE.get(issue.type) ?? {
    ruleId: `qa.${issue.type}`, issueType: issue.type,
    severity: issue.severity, disposition: 'warn', core: false, category: 'visual',
    description: 'Unregistered detector rule (default: warn).',
  };
}

export interface ExportWaiver {
  ruleId: string;
  /** When set, waives only this finding; otherwise all findings of the rule. */
  issueId?: string;
  operator: string;
  reason: string;
  /** ISO timestamp (audit only; excluded from report/manifest hashes). */
  at: string;
}

export interface DispositionFinding {
  ruleId: string;
  issueType?: string;
  /** Policy severity from the registry (separate from disposition). */
  severity: DiagnosticSeverity;
  /** Severity the detector itself assigned, when detector-sourced. */
  detectorSeverity?: string;
  disposition: ExportDisposition;
  core: boolean;
  category: DispositionCategory;
  sceneId: string;
  objectId?: string;
  issueId?: string;
  /** Detector object-version binding (staleness evidence). */
  objectVersion?: string;
  position?: Vec3;
  message: string;
  waived: boolean;
  waiver?: ExportWaiver;
}

export interface SceneDispositionBinding {
  sceneId: string;
  sceneRevision: number;
  sceneHash: string;
  qaReportHash: string;
  m13ResultHash: string;
}

export interface ExportDispositionReport {
  policyVersion: string;
  rulesVersion: string;
  commercial: boolean;
  sceneBindings: SceneDispositionBinding[];
  findings: DispositionFinding[];
  /** Blocking findings not covered by a waiver. */
  blocking: DispositionFinding[];
  warnings: DispositionFinding[];
  waiversApplied: ExportWaiver[];
  waiversRejected: { waiver: ExportWaiver; reason: string }[];
  verdict: 'pass' | 'blocked';
  computedAt: string;
  reportHash: string;
}

export interface SceneDispositionInput { scene: SceneData; sceneRevision: number }

export interface ExportDispositionInput {
  scenes: SceneDispositionInput[];
  commercial: boolean;
  assetIndex?: QaAssetIndexEntry[];
  knownSceneIds?: string[];
  environmentFingerprint?: string;
  /** Script-graph compile diagnostics (error severity -> compile block). */
  compileDiagnostics?: { graphId: string; diagnostics: { severity: string; code?: string; message: string; nodeId?: string }[] }[];
  missingAssets?: { assetId: string; referencedBy: string[] }[];
  missingGraphs?: string[];
  missingScenes?: string[];
  licenseBlocked?: { assetId: string; name: string; reasons: string[] }[];
  qualityFailures?: { assetId: string; name: string; errors: string[] }[];
  assetHashMismatches?: { assetId: string; expected: string; actual: string }[];
  waivers?: ExportWaiver[];
  /** Injectable clock for deterministic tests. */
  now?: () => string;
}

function findingFromIssue(issue: DiagnosticIssue, sceneId: string, commercial: boolean): DispositionFinding {
  const rule = ruleForIssue(issue);
  const disposition: ExportDisposition = rule.commercialOnly && !commercial ? 'warn' : rule.disposition;
  return {
    ruleId: rule.ruleId, issueType: issue.type,
    severity: rule.severity, detectorSeverity: issue.severity,
    disposition, core: rule.core, category: rule.category,
    sceneId, objectId: issue.objectId, issueId: issue.issueId,
    objectVersion: issue.objectVersion, position: issue.position,
    message: issue.evidence, waived: false,
  };
}

function syntheticFinding(
  ruleId: string, sceneId: string, message: string, commercial: boolean,
  extra: Partial<DispositionFinding> = {},
): DispositionFinding {
  const rule = RULE_BY_ID.get(ruleId)!;
  const disposition: ExportDisposition = rule.commercialOnly && !commercial ? 'warn' : rule.disposition;
  return {
    ruleId, severity: rule.severity, disposition,
    core: rule.core, category: rule.category,
    sceneId, message, waived: false, ...extra,
  };
}

function hashableWaiver(w: ExportWaiver): Omit<ExportWaiver, 'at'> {
  return { ruleId: w.ruleId, ...(w.issueId ? { issueId: w.issueId } : {}), operator: w.operator, reason: w.reason };
}

export function computeDispositionReportHash(r: Omit<ExportDispositionReport, 'reportHash' | 'computedAt'>): string {
  return sha256Hex(canonicalJson({
    policyVersion: r.policyVersion, rulesVersion: r.rulesVersion, commercial: r.commercial,
    sceneBindings: r.sceneBindings,
    findings: r.findings.map((f) => ({
      ruleId: f.ruleId, issueType: f.issueType ?? null, severity: f.severity,
      disposition: f.disposition, core: f.core, sceneId: f.sceneId,
      objectId: f.objectId ?? null, issueId: f.issueId ?? null,
      objectVersion: f.objectVersion ?? null, message: f.message, waived: f.waived,
      waiver: f.waiver ? hashableWaiver(f.waiver) : null,
    })),
    waiversRejected: r.waiversRejected.map((x) => ({ waiver: hashableWaiver(x.waiver), reason: x.reason })),
    verdict: r.verdict,
  })).slice(0, 32);
}

/**
 * Fresh export-time validation. Runs M13 + M32 detectors per scene and
 * folds in compile/closure/license/quality/security findings supplied by
 * the caller (the build pipeline). Deterministic for identical inputs
 * (waiver timestamps and computedAt are excluded from the report hash).
 */
export function computeExportDisposition(input: ExportDispositionInput): ExportDispositionReport {
  const now = input.now ?? (() => new Date().toISOString());
  const findings: DispositionFinding[] = [];
  const bindings: SceneDispositionBinding[] = [];

  for (const { scene, sceneRevision } of input.scenes) {
    // Structure: unloadable scenes are a core block (validated, not
    // assumed). Detectors cannot run on an unloadable scene, so the
    // binding records the failure explicitly instead of crashing.
    let structureError: string | null = null;
    try {
      validateSceneData(scene);
    } catch (e) {
      structureError = e instanceof Error ? e.message : String(e);
      findings.push(syntheticFinding('structure.scene-unloadable', scene.sceneId,
        `scene ${scene.sceneId} fails structural validation: ${structureError}`, input.commercial));
    }
    if (structureError !== null) {
      let hash = 'unloadable';
      try { hash = sceneSnapshotHash(scene); } catch { /* keep marker */ }
      bindings.push({ sceneId: scene.sceneId, sceneRevision, sceneHash: hash, qaReportHash: 'unloadable', m13ResultHash: 'unloadable' });
      continue;
    }
    const qa = diagnoseQa(scene, sceneRevision, {
      ...(input.assetIndex ? { assetIndex: input.assetIndex } : {}),
      ...(input.knownSceneIds ? { knownSceneIds: input.knownSceneIds } : {}),
      commercialMode: input.commercial,
      environmentFingerprint: input.environmentFingerprint ?? 'export',
    });
    const m13 = diagnoseScene(scene, sceneRevision);
    bindings.push({
      sceneId: scene.sceneId, sceneRevision,
      sceneHash: sceneSnapshotHash(scene),
      qaReportHash: qa.reportHash, m13ResultHash: m13.resultHash,
    });
    for (const issue of qa.issues) findings.push(findingFromIssue(issue, scene.sceneId, input.commercial));
    for (const issue of m13.issues) findings.push(findingFromIssue(issue, scene.sceneId, input.commercial));
  }

  const firstSceneId = input.scenes[0]?.scene.sceneId ?? '';
  for (const g of input.compileDiagnostics ?? []) {
    for (const d of g.diagnostics) {
      if (d.severity !== 'error') continue;
      findings.push(syntheticFinding('compile.graph-failure', firstSceneId,
        `graph ${g.graphId} compile error${d.code ? ` [${d.code}]` : ''}: ${d.message}`, input.commercial,
        { objectId: g.graphId, ...(d.nodeId ? { issueId: `${g.graphId}:${d.nodeId}` } : {}) }));
    }
  }
  for (const m of input.missingAssets ?? []) {
    findings.push(syntheticFinding('resource.missing-asset', firstSceneId,
      `missing asset ${m.assetId} (referenced by ${m.referencedBy.join(', ')})`, input.commercial, { objectId: m.assetId }));
  }
  for (const g of input.missingGraphs ?? []) {
    findings.push(syntheticFinding('resource.missing-graph', firstSceneId, `missing script graph ${g}`, input.commercial, { objectId: g }));
  }
  for (const s of input.missingScenes ?? []) {
    findings.push(syntheticFinding('resource.missing-scene', firstSceneId, `missing scene ${s}`, input.commercial, { objectId: s }));
  }
  for (const b of input.licenseBlocked ?? []) {
    findings.push(syntheticFinding('license.noncompliant', firstSceneId,
      `license blocked: ${b.name} (${b.assetId}): ${b.reasons.join('; ')}`, input.commercial, { objectId: b.assetId }));
  }
  for (const q of input.qualityFailures ?? []) {
    findings.push(syntheticFinding('quality.m36-mandatory', firstSceneId,
      `M36 quality gate: ${q.name} (${q.assetId}): ${q.errors.join('; ')}`, input.commercial, { objectId: q.assetId }));
  }
  for (const h of input.assetHashMismatches ?? []) {
    findings.push(syntheticFinding('security.asset-hash-mismatch', firstSceneId,
      `asset ${h.assetId} content hash mismatch (registered ${h.expected.slice(0, 12)}…, actual ${h.actual.slice(0, 12)}…)`,
      input.commercial, { objectId: h.assetId }));
  }

  // ---- waivers ------------------------------------------------------------
  const waiversApplied: ExportWaiver[] = [];
  const waiversRejected: { waiver: ExportWaiver; reason: string }[] = [];
  for (const w of input.waivers ?? []) {
    const rule = RULE_BY_ID.get(w.ruleId);
    if (!rule) { waiversRejected.push({ waiver: w, reason: `unknown rule ${w.ruleId}` }); continue; }
    if (rule.core) { waiversRejected.push({ waiver: w, reason: `core rule ${w.ruleId} cannot be waived` }); continue; }
    if (!w.operator.trim() || !w.reason.trim()) { waiversRejected.push({ waiver: w, reason: 'waiver requires operator and reason' }); continue; }
    const targets = findings.filter((f) => f.ruleId === w.ruleId && f.disposition === 'block' && !f.waived
      && (w.issueId === undefined || f.issueId === w.issueId));
    if (!targets.length) { waiversRejected.push({ waiver: w, reason: `no blocking finding matches waiver for ${w.ruleId}${w.issueId ? ` issue ${w.issueId}` : ''}` }); continue; }
    for (const t of targets) { t.waived = true; t.waiver = w; }
    waiversApplied.push(w);
  }

  const blocking = findings.filter((f) => f.disposition === 'block' && !f.waived);
  const warnings = findings.filter((f) => f.disposition === 'warn');
  const base: Omit<ExportDispositionReport, 'reportHash' | 'computedAt'> = {
    policyVersion: EXPORT_POLICY_VERSION, rulesVersion: EXPORT_RULES_VERSION,
    commercial: input.commercial, sceneBindings: bindings,
    findings, blocking, warnings, waiversApplied, waiversRejected,
    verdict: blocking.length ? 'blocked' : 'pass',
  };
  return { ...base, computedAt: now(), reportHash: computeDispositionReportHash(base) };
}

/**
 * Binding validation for a previously computed report. Any mismatch
 * (scene hash/revision, rule version, policy version, commercial flag,
 * report hash) makes the report stale: export must recompute, never
 * trust it. Returns explicit reasons.
 */
export function validateDispositionReport(
  report: ExportDispositionReport,
  current: { scenes: SceneDispositionInput[]; commercial: boolean },
): { ok: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (report.policyVersion !== EXPORT_POLICY_VERSION) reasons.push(`policy version ${report.policyVersion} != ${EXPORT_POLICY_VERSION}`);
  if (report.rulesVersion !== EXPORT_RULES_VERSION) reasons.push(`rule version ${report.rulesVersion} != ${EXPORT_RULES_VERSION}`);
  if (report.commercial !== current.commercial) reasons.push(`commercial flag ${report.commercial} != ${current.commercial}`);
  if (report.sceneBindings.length !== current.scenes.length) reasons.push('scene count changed');
  for (const { scene, sceneRevision } of current.scenes) {
    const b = report.sceneBindings.find((x) => x.sceneId === scene.sceneId);
    if (!b) { reasons.push(`scene ${scene.sceneId} not in report bindings`); continue; }
    if (b.sceneRevision !== sceneRevision) reasons.push(`scene ${scene.sceneId} revision ${b.sceneRevision} != ${sceneRevision} (stale)`);
    if (b.sceneHash !== sceneSnapshotHash(scene)) reasons.push(`scene ${scene.sceneId} content changed since report (stale)`);
  }
  const recomputed = computeDispositionReportHash(report);
  if (recomputed !== report.reportHash) reasons.push('report hash mismatch (tampered or corrupted)');
  return { ok: reasons.length === 0, reasons };
}

/** Human-readable blocking lines with locations, for export failure output. */
export function formatBlockingReasons(report: ExportDispositionReport): string[] {
  return report.blocking.map((f) => {
    const loc = f.objectId ? ` [${f.sceneId}/${f.objectId}${f.position ? ` @ ${[f.position.x, f.position.y, f.position.z].map((n) => Math.round(n * 100) / 100).join(',')}` : ''}]` : ` [${f.sceneId}]`;
    return `${f.ruleId}${loc}: ${f.message}`;
  });
}
