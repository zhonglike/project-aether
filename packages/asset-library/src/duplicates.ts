// F5 duplicate asset finder: exact duplicates by content hash and
// near-duplicate candidates for human review. Hash-equal is NOT
// license-equal: every group surfaces per-asset license judgements
// and flags intra-group conflicts. Merge support stops at an impact
// report — merging itself stays behind explicit governance flows;
// nothing here deletes or merges anything.
import { judgeLicense, type LicenseMenu } from '@aether/engine-core';
import type { LibraryEntry } from './store.js';
import type { AssetReferenceReport } from './references.js';
import { describeReference } from './references.js';

export interface DuplicateMember {
  assetId: string;
  name: string;
  contentHash: string;
  byteLength: number;
  format: string;
  kind: string;
  menu: LicenseMenu;
  licenseId: string;
  integrityError?: string | undefined;
}

export interface ExactDuplicateGroup {
  contentHash: string;
  members: DuplicateMember[];
  /** True when members disagree on license menu or license id. */
  licenseConflict: boolean;
  conflictDetail?: string | undefined;
}

export interface NearDuplicateCandidate {
  a: DuplicateMember;
  b: DuplicateMember;
  reasons: string[];
  licenseConflict: boolean;
}

export interface DuplicateReport {
  exactGroups: ExactDuplicateGroup[];
  nearCandidates: NearDuplicateCandidate[];
  totalAssets: number;
}

function memberOf(e: LibraryEntry): DuplicateMember {
  const j = judgeLicense(e.license);
  return {
    assetId: e.assetId,
    name: e.name,
    contentHash: e.contentHash,
    byteLength: e.byteLength,
    format: e.format,
    kind: e.kind,
    menu: j.menu,
    licenseId: e.license.asset.licenseId,
    integrityError: e.integrityError,
  };
}

function conflictOf(members: DuplicateMember[]): { conflict: boolean; detail?: string } {
  const menus = new Set(members.map((m) => m.menu));
  const ids = new Set(members.map((m) => m.licenseId));
  if (menus.size <= 1 && ids.size <= 1) return { conflict: false };
  const parts = members.map((m) => `${m.name}: ${m.licenseId}/${m.menu}`);
  return { conflict: true, detail: `license disagreement within group — ${parts.join('; ')}` };
}

/** Normalize a file name for comparison: lowercase, strip extension,
 * copy suffixes (" (1)", "-copy", "_v2" kept), separators to spaces. */
export function normalizeAssetName(name: string): string {
  let n = name.toLowerCase();
  n = n.replace(/\.[a-z0-9]+$/, '');
  n = n.replace(/[\s_-]*\((\d+|copy)\)\s*$/, '');
  n = n.replace(/[\s_-]+copy\s*$/, '');
  n = n.replace(/[^a-z0-9]+/g, ' ').trim();
  return n;
}

function editDistance(a: string, b: string): number {
  const m = a.length, n = b.length;
  if (Math.abs(m - n) > 2) return 3;
  const dp: number[] = Array.from({ length: n + 1 }, (_, j) => j);
  for (let i = 1; i <= m; i++) {
    let prev = dp[0]!;
    dp[0] = i;
    for (let j = 1; j <= n; j++) {
      const tmp = dp[j]!;
      dp[j] = Math.min(dp[j]! + 1, dp[j - 1]! + 1, prev + (a[i - 1] === b[j - 1] ? 0 : 1));
      prev = tmp;
    }
  }
  return dp[n]!;
}

function tokenOverlap(a: string, b: string): boolean {
  const ta = new Set(a.split(' ').filter(Boolean));
  const tb = new Set(b.split(' ').filter(Boolean));
  if (ta.size === 0 || tb.size === 0) return false;
  let shared = 0;
  for (const t of ta) if (tb.has(t)) shared++;
  return shared / Math.min(ta.size, tb.size) >= 0.5;
}

export function findDuplicates(entries: LibraryEntry[]): DuplicateReport {
  const members = entries.map(memberOf);
  const byHash = new Map<string, DuplicateMember[]>();
  for (const m of members) {
    if (!m.contentHash) continue;
    (byHash.get(m.contentHash) ?? byHash.set(m.contentHash, []).get(m.contentHash)!).push(m);
  }
  const exactGroups: ExactDuplicateGroup[] = [];
  const exactPairs = new Set<string>();
  for (const [contentHash, group] of byHash) {
    if (group.length < 2) continue;
    const { conflict, detail } = conflictOf(group);
    exactGroups.push({ contentHash, members: group, licenseConflict: conflict, conflictDetail: detail });
    for (let i = 0; i < group.length; i++) {
      for (let j = i + 1; j < group.length; j++) exactPairs.add(`${group[i]!.assetId}|${group[j]!.assetId}`);
    }
  }

  const nearCandidates: NearDuplicateCandidate[] = [];
  for (let i = 0; i < members.length; i++) {
    for (let j = i + 1; j < members.length; j++) {
      const a = members[i]!, b = members[j]!;
      if (exactPairs.has(`${a.assetId}|${b.assetId}`)) continue;
      if (a.kind !== b.kind || a.format !== b.format) continue;
      const reasons: string[] = [];
      const na = normalizeAssetName(a.name);
      const nb = normalizeAssetName(b.name);
      if (na.length > 0 && na === nb) reasons.push(`normalized names match ("${na}")`);
      else if (na.length >= 4 && nb.length >= 4 && editDistance(na, nb) <= 2) reasons.push(`names within edit distance 2 ("${na}" ~ "${nb}")`);
      if (a.byteLength === b.byteLength && a.byteLength > 0 && tokenOverlap(na, nb)) {
        reasons.push(`identical byte length (${a.byteLength}) with overlapping name tokens`);
      }
      if (reasons.length === 0) continue;
      nearCandidates.push({ a, b, reasons, licenseConflict: conflictOf([a, b]).conflict });
    }
  }
  return { exactGroups, nearCandidates, totalAssets: entries.length };
}

export interface MergeImpact {
  keepAssetId: string;
  removeAssetIds: string[];
  /** References that would need repointing to the kept asset. */
  repoint: { fromAssetId: string; locations: string[] }[];
  totalRepointReferences: number;
  /** License consequence of keeping keepAssetId's record. */
  licenseConsequence: string;
  licenseConflict: boolean;
  /** Referenced/quarantined states that a merge must preserve. */
  stateNotes: string[];
  /** Always true: this is a report, not an executed merge. */
  reportOnly: true;
}

/** Impact report for a hypothetical merge. Executes nothing. */
export function mergeImpact(
  entries: LibraryEntry[],
  references: AssetReferenceReport,
  groupAssetIds: string[],
  keepAssetId: string,
): MergeImpact {
  const byId = new Map(entries.map((e) => [e.assetId, e]));
  const keep = byId.get(keepAssetId);
  if (!keep) throw new Error(`keep asset ${keepAssetId} not in library`);
  const removeAssetIds = groupAssetIds.filter((id) => id !== keepAssetId);
  const repoint: MergeImpact['repoint'] = [];
  let total = 0;
  for (const id of removeAssetIds) {
    const refs = references.byAsset[id] ?? [];
    if (refs.length > 0) {
      repoint.push({ fromAssetId: id, locations: refs.map(describeReference) });
      total += refs.length;
    }
  }
  const members = groupAssetIds.map((id) => byId.get(id)).filter((e): e is LibraryEntry => Boolean(e)).map(memberOf);
  const { conflict, detail } = conflictOf(members);
  const keepJudgement = judgeLicense(keep.license);
  const stateNotes: string[] = [];
  for (const m of members) {
    const refs = references.byAsset[m.assetId] ?? [];
    if (refs.length > 0) stateNotes.push(`${m.name} is referenced ${refs.length}x — references must be repointed, never dropped`);
    if (m.menu === 'unverified') stateNotes.push(`${m.name} is license-unverified (quarantined) — merging must not launder it into the kept asset's license`);
    if (m.integrityError) stateNotes.push(`${m.name} has an integrity error — resolve before any merge`);
  }
  return {
    keepAssetId,
    removeAssetIds,
    repoint,
    totalRepointReferences: total,
    licenseConsequence: conflict
      ? `LICENSE CONFLICT: ${detail}. Keeping ${keep.name} would apply ${keep.license.asset.licenseId}/${keepJudgement.menu} to merged content; the conflict must be resolved by a human first.`
      : `All group members agree on ${keep.license.asset.licenseId}/${keepJudgement.menu}; keeping ${keep.name} preserves the license position.`,
    licenseConflict: conflict,
    stateNotes,
    reportOnly: true,
  };
}
