// M9-T36 batch-delete plan unit checks (review #8 action item, five rules):
// locked filtered before transaction build with explicit reasons; remaining
// form one atomic transaction; report keeps deleted/skipped/failed distinct.
// Run: npx tsx tests/unit-batch-delete.mts
import {
  planBatchDelete, describeBatchDelete, type BatchDeleteEntityLike,
} from '../apps/editor/src/batchDelete.js';

let failures = 0;
function check(name: string, cond: boolean, detail = ''): void {
  if (cond) console.log(`  ok: ${name}`);
  else { failures++; console.error(`  FAIL: ${name} ${detail}`); }
}

const E = (id: string, parentId: string | null = null, locked = false): BatchDeleteEntityLike =>
  ({ id, parentId, ...(locked ? { locked: true } : {}) });

const entities: Record<string, BatchDeleteEntityLike> = {
  a: E('a'), b: E('b', null, true), c: E('c'),
  p: E('p'), kid: E('kid', 'p'), grandkid: E('grandkid', 'kid'),
  q: E('q'), qkid: E('qkid', 'q', true),
};

// Locked skipped with reason, rest planned for one transaction.
{
  const plan = planBatchDelete(['a', 'b', 'c'], entities);
  check('locked filtered before build', plan.deleteIds.join(',') === 'a,c', JSON.stringify(plan));
  check('locked skip reason explicit', plan.skipped.length === 1 && plan.skipped[0]!.id === 'b' && plan.skipped[0]!.reason === 'locked');
}

// Missing id reported, not silently dropped.
{
  const plan = planBatchDelete(['a', 'ghost'], entities);
  check('missing reported', plan.deleteIds.join(',') === 'a' && plan.skipped[0]?.reason === 'missing');
}

// Selected descendant skipped (parent delete covers it via promotion policy
// at core level; batch plan only deletes roots).
{
  const plan = planBatchDelete(['p', 'kid', 'grandkid'], entities);
  check('descendant-of-selected skipped', plan.deleteIds.join(',') === 'p'
    && plan.skipped.map((s) => s.reason).join(',') === 'descendant-of-selected,descendant-of-selected', JSON.stringify(plan));
}

// Root with locked descendant is skipped entirely (rule 5 strictness:
// deleting it would reparent the locked descendant).
{
  const plan = planBatchDelete(['q', 'a'], entities);
  check('locked-descendant blocks root', plan.deleteIds.join(',') === 'a'
    && plan.skipped.length === 1 && plan.skipped[0]!.reason === 'locked-descendant' && plan.skipped[0]!.blockedBy === 'qkid', JSON.stringify(plan));
}

// Locked entity selected directly alongside its parent: parent blocked too.
{
  const plan = planBatchDelete(['q', 'qkid'], entities);
  check('locked child + parent both skipped', plan.deleteIds.length === 0
    && plan.skipped.map((s) => `${s.id}:${s.reason}`).join(',') === 'q:locked-descendant,qkid:locked', JSON.stringify(plan));
}

// Report distinguishes deleted / skipped / failed (rule 4).
{
  const ok = describeBatchDelete({ deleted: ['a', 'c'], skipped: [{ id: 'b', reason: 'locked' }] });
  check('report shows deleted + skipped reasons', ok.includes('已删除 2') && ok.includes('b:锁定'), ok);
  const failed = describeBatchDelete({ deleted: [], skipped: [{ id: 'b', reason: 'locked' }], failed: { code: 'VALIDATION', message: 'entity b is locked' } });
  check('report shows failure as failure, not partial success', failed.includes('失败') && failed.includes('未删除任何实体') && failed.includes('b:锁定'), failed);
  const none = describeBatchDelete({ deleted: [], skipped: [{ id: 'b', reason: 'locked' }] });
  check('report all-skipped distinct', none.includes('全部跳过') && !none.includes('已删除'), none);
}

if (failures > 0) { console.error(`unit-batch-delete: ${failures} FAIL`); process.exit(1); }
console.log('unit-batch-delete: PASS');
