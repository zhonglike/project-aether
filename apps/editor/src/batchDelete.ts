import { t, useI18n } from '@aether/editor-ui';
// Batch-delete planning (M9-T36, review #8 action item).
//
// Five rules for batch deletion with locked entities:
//  1. Locked objects are filtered BEFORE the transaction is built and are
//     reported explicitly (per id, with reason) — never silently dropped.
//  2. The remaining unlocked objects are submitted as ONE atomic transaction.
//  3. Any failure among the remaining objects rolls back the whole
//     transaction (executor semantics; covered by core test M9-T36).
//  4. Partial success must never masquerade as full success: the result
//     report distinguishes deleted / skipped / failed.
//  5. Undo restores only actually deleted objects and does not change
//     skipped ones. To keep that strict, a selected root whose subtree
//     contains a locked entity is itself skipped (reason
//     'locked-descendant'): deleting the root would reparent the locked
//     descendant, i.e. change a locked object.

export interface BatchDeleteEntityLike {
  id: string;
  parentId: string | null;
  locked?: boolean;
}

export type BatchDeleteSkipReason = 'locked' | 'missing' | 'descendant-of-selected' | 'locked-descendant';

export interface BatchDeleteSkip {
  id: string;
  reason: BatchDeleteSkipReason;
  /** For 'locked-descendant': the locked descendant that blocks deletion. */
  blockedBy?: string;
}

export interface BatchDeletePlan {
  /** Roots to delete in one atomic transaction. */
  deleteIds: string[];
  /** Selected ids not deleted, each with an explicit reason. */
  skipped: BatchDeleteSkip[];
}

export interface BatchDeleteReport {
  deleted: string[];
  skipped: BatchDeleteSkip[];
  /** Present when the transaction was rejected: nothing was deleted. */
  failed?: { code: string; message: string };
}

export function planBatchDelete(
  selectedIds: string[],
  entities: Record<string, BatchDeleteEntityLike>,
): BatchDeletePlan {
  const selected = new Set(selectedIds);
  const childrenOf = new Map<string, string[]>();
  for (const e of Object.values(entities)) {
    if (e.parentId) {
      const arr = childrenOf.get(e.parentId) ?? [];
      arr.push(e.id);
      childrenOf.set(e.parentId, arr);
    }
  }
  const firstLockedDescendant = (rootId: string): string | null => {
    const stack = [...(childrenOf.get(rootId) ?? [])];
    const seen = new Set<string>();
    while (stack.length > 0) {
      const id = stack.pop()!;
      if (seen.has(id)) continue;
      seen.add(id);
      const e = entities[id];
      if (!e) continue;
      if (e.locked === true) return id;
      for (const c of childrenOf.get(id) ?? []) stack.push(c);
    }
    return null;
  };

  const deleteIds: string[] = [];
  const skipped: BatchDeleteSkip[] = [];
  for (const id of selectedIds) {
    const e = entities[id];
    if (!e) { skipped.push({ id, reason: 'missing' }); continue; }
    if (e.locked === true) { skipped.push({ id, reason: 'locked' }); continue; }
    let cur = e.parentId;
    let descendant = false;
    while (cur) {
      if (selected.has(cur)) { descendant = true; break; }
      cur = entities[cur]?.parentId ?? null;
    }
    if (descendant) { skipped.push({ id, reason: 'descendant-of-selected' }); continue; }
    const blocker = firstLockedDescendant(id);
    if (blocker) { skipped.push({ id, reason: 'locked-descendant', blockedBy: blocker }); continue; }
    deleteIds.push(id);
  }
  return { deleteIds, skipped };
}

const REASON_LABEL: Record<BatchDeleteSkipReason, string> = {
  locked: t('ed.batchdeletets.0b707d'),
  missing: t('ed.batchdeletets.0d864b'),
  'descendant-of-selected': t('ed.batchdeletets.f65f0c'),
  'locked-descendant': t('ed.batchdeletets.78951a'),
};

/** Human-readable summary that keeps deleted / skipped / failed distinct. */
export function describeBatchDelete(report: BatchDeleteReport): string {
  const skipText = report.skipped.length > 0
    ? t('ed.batchdelete.skip', { count: report.skipped.length, detail: report.skipped.map((s) => `${s.id}:${REASON_LABEL[s.reason]}`).join('、') })
    : '';
  if (report.failed) {
    return t('ed.batchdeletets.e653eb', { a0: report.failed.code, a1: report.failed.message, a2: skipText });
  }
  if (report.deleted.length === 0) {
    return t('ed.batchdeletets.85d500', { a0: skipText });
  }
  return t('ed.batchdeletets.0fec46', { a0: report.deleted.length, a1: skipText });
}
