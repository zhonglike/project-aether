// F1 hierarchy filter unit checks (pure view logic).
// Run: npx tsx tests/unit-hierarchy-filter.mts
import type { EntityData } from '@aether/engine-core';
import { filterHierarchy, matchEntity } from '../apps/editor/src/hierarchyFilter.js';

let failures = 0;
function check(name: string, cond: boolean, detail = ''): void {
  if (cond) console.log(`  ok: ${name}`);
  else { failures++; console.error(`  FAIL: ${name} ${detail}`); }
}

function ent(id: string, name: string, parentId: string | null, extra: Partial<EntityData> = {}): EntityData {
  return {
    id, name, parentId, layer: 'Default', visible: true, locked: false,
    tags: [], components: {}, ...extra,
  } as EntityData;
}

const entities: Record<string, EntityData> = {
  root: ent('root', 'Village', null, { tags: ['group'] }),
  house: ent('house', 'House Alpha', 'root', { components: { MeshRenderer: {}, Collider: {} } }),
  door: ent('door', 'Door', 'house', { components: { Interactable: {} }, locked: true }),
  rock: ent('rock', 'Rock', 'root', { components: { MeshRenderer: {} }, layer: 'Props', visible: false }),
  tree: ent('tree', 'Pine Tree', null, { components: { MeshRenderer: {} } }),
};

check('empty query returns all rows matched', filterHierarchy(entities, '').length === 5 && filterHierarchy(entities, '').every((r) => r.matched));
check('name match case-insensitive', matchEntity(entities['house']!, 'ALPHA'));
check('component match', matchEntity(entities['door']!, 'interactable'));
check('tag match', matchEntity(entities['root']!, 'group'));
check('layer match', matchEntity(entities['rock']!, 'props'));
check('multi-token AND', matchEntity(entities['house']!, 'house mesh') && !matchEntity(entities['house']!, 'house interactable'));

const doorRows = filterHierarchy(entities, 'door');
check('descendant match keeps ancestor context', doorRows.map((r) => r.entity.id).join(',') === 'root,house,door', doorRows.map((r) => r.entity.id).join(','));
check('context rows flagged unmatched', doorRows[0]!.matched === false && doorRows[2]!.matched === true);
check('depth preserved under filter', doorRows[2]!.depth === 2);

const meshRows = filterHierarchy(entities, 'meshrenderer');
check('component filter finds all mesh entities', meshRows.filter((r) => r.matched).map((r) => r.entity.id).sort().join(',') === 'house,rock,tree');
check('locked/hidden entities remain filterable with flags intact', (() => {
  const rows = filterHierarchy(entities, 'rock');
  return rows.some((r) => r.entity.id === 'rock' && r.entity.visible === false);
})());
check('no-match query returns empty', filterHierarchy(entities, 'zzqq').length === 0);
check('filter does not mutate entities', JSON.stringify(Object.keys(entities).sort()) === '["door","house","rock","root","tree"]' && entities['door']!.locked === true);

if (failures > 0) { console.error(`\n${failures} FAILURES`); process.exit(1); }
console.log('\nUNIT HIERARCHY FILTER PASS');
