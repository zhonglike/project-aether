// M9 editor e2e: drives the real editor store against a live backend.
// Run: AETHER_E2E_BASE=http://127.0.0.1:8000 npx tsx tests/e2e-editor-m9.mts
const BASE = process.env.AETHER_E2E_BASE ?? 'http://127.0.0.1:8000';
const origFetch = globalThis.fetch;
globalThis.fetch = ((input: string | URL | Request, init?: RequestInit) => {
  const url = typeof input === 'string' && input.startsWith('/') ? BASE + input : input;
  return origFetch(url as never, init);
}) as typeof fetch;

const { initSession } = await import('../apps/editor/src/api.js');
const { useEditor, entityTransform } = await import('../apps/editor/src/store.js');

function assert(cond: boolean, msg: string): void {
  if (!cond) throw new Error(`E2E FAIL: ${msg}`);
  console.log(`  ok: ${msg}`);
}
const st = () => useEditor.getState();

await initSession();
await st().init();
await st().createProject('M9 E2E Project');
await st().createScene('M9 E2E Scene');
assert(st().sceneId !== null, 'scene opened');

// --- Unit 2: gizmo commit/cancel semantics -------------------------------
const ids: string[] = [];
for (const name of ['A', 'B', 'C']) {
  const r = await st().submit('entity.create', { name: `M9-${name}` });
  assert(r.status === 'committed', `create ${name}`);
  ids.push(Object.values(st().mirror!.entities).find((e) => e.name === `M9-${name}`)!.id);
}
st().setSelection(ids);
assert(st().selectedIds.length === 3, 'multi-selection holds 3 entities');

const revBefore = st().revision;
// Cancel: preview then cancel -> zero commands.
st().beginGizmo();
st().updateGizmo({ [ids[0]!]: { position: { x: 99, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } } });
st().cancelGizmo();
assert(st().revision === revBefore, 'gizmo cancel produces zero commands (revision unchanged)');
assert(entityTransform(st().mirror!.entities[ids[0]!]!).position.x === 0, 'cancel leaves transform untouched');

// Commit: one transaction for 3 entities -> revision +1 exactly.
st().beginGizmo();
const preview: Record<string, ReturnType<typeof entityTransform>> = {};
ids.forEach((id, i) => {
  preview[id] = { position: { x: i + 1, y: 0, z: 0 }, rotation: { x: 0, y: 45 * i, z: 0 }, scale: { x: 1, y: 1, z: 1 } };
});
st().updateGizmo(preview);
const commitRes = await st().commitGizmo();
assert(commitRes?.status === 'committed', 'gizmo commit committed');
assert(st().revision === revBefore + 1, 'gizmo commit is exactly one transaction (revision +1)');
assert(entityTransform(st().mirror!.entities[ids[2]!]!).position.x === 3, 'committed transform applied to mirror');

await st().undo();
assert(st().revision === revBefore + 2, 'undo advances revision');
assert(entityTransform(st().mirror!.entities[ids[2]!]!).position.x === 0, 'undo restores pre-gizmo transform');
await st().redo();
assert(entityTransform(st().mirror!.entities[ids[2]!]!).position.x === 3, 'redo reapplies gizmo transform');

// Player mode: edit commands unreachable.
st().setMode('player');
const revP = st().revision;
const pr = await st().submit('entity.create', { name: 'M9-PlayerHack' });
assert(pr.status === 'rejected' && pr.code === 'PLAYER_MODE', 'player mode rejects edit command');
assert(st().revision === revP, 'player mode attempt leaves revision unchanged');
st().setMode('developer');

// --- Unit 3: hierarchy flags/group/lock ----------------------------------
const g = await st().groupSelected('M9 Group');
assert(g?.status === 'committed', 'group selected committed as one transaction');
const groupId = st().selectedIds[0]!;
assert(st().mirror!.entities[ids[0]!]!.parentId === groupId, 'children reparented into group');
const ug = await st().ungroupSelected();
assert(ug?.status === 'committed', 'ungroup committed');
assert(st().mirror!.entities[ids[0]!]!.parentId === null, 'ungroup restores root parenting');

const fr = await st().setEntityFlags([ids[0]!], { locked: true, layer: 'Props', visible: false });
assert(fr.status === 'committed', 'setFlags committed');
const lr = await st().submit('entity.rename', { entityId: ids[0]!, name: 'LockedRename' });
assert(lr.status === 'rejected', 'locked entity rejects rename via pipeline');
const cr = await st().commitTransforms([{ entityId: ids[0]!, transform: { position: { x: 7, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } } }]);
assert(cr.status === 'rejected', 'locked entity rejects gizmo commit');
await st().setEntityFlags([ids[0]!], { locked: false, visible: true });
assert(st().mirror!.entities[ids[0]!]!.layer === 'Props', 'layer assignment persisted in mirror');

// --- Unit 4: inspector field editing --------------------------------------
st().setSelection([ids[1]!]);
const fr2 = await st().setComponentField([ids[1]!], 'Transform', 'position', { x: 4, y: 1, z: -2 });
assert(fr2.status === 'committed', 'inspector vec3 field commit');
assert(entityTransform(st().mirror!.entities[ids[1]!]!).position.x === 4, 'inspector edit reflected in mirror');
const revI = st().revision;
const bad = await st().setComponentField([ids[1]!], 'Camera', 'fov', 999);
assert(bad.status === 'rejected' && bad.code === 'VALIDATION', 'out-of-range fov rejected by local schema validation');
assert(st().revision === revI, 'invalid inspector value never submitted (revision unchanged)');
const bad2 = await st().setComponentField([ids[1]!], 'Light', 'color', 'not-a-color');
assert(bad2.status === 'rejected', 'invalid color rejected');
const add = await st().addComponent([ids[1]!], 'Camera');
assert(add.status === 'committed', 'add component committed');
assert(st().mirror!.entities[ids[1]!]!.components['Camera']!['fov'] === 60, 'added component has schema defaults');
const okFov = await st().setComponentField([ids[1]!], 'Camera', 'fov', 75);
assert(okFov.status === 'committed', 'valid fov commit');
await st().undo();
assert(st().mirror!.entities[ids[1]!]!.components['Camera']!['fov'] === 60, 'undo restores inspector edit');
const rem = await st().removeComponent([ids[1]!], 'Camera');
assert(rem.status === 'committed', 'remove component committed');
assert(!st().mirror!.entities[ids[1]!]!.components['Camera'], 'component removed from mirror');
// Multi-select batch field edit = one transaction.
const revM = st().revision;
const multi = await st().setComponentField(ids, 'MeshRenderer', 'material', 'stone');
assert(multi.status === 'committed', 'multi-select field edit committed');
assert(st().revision === revM + 1, 'multi-select field edit is one transaction');

// --- Unit 5: duplicate/delete/align ---------------------------------------
st().setSelection([ids[0]!]);
const dup = await st().duplicateSelected();
assert(dup?.status === 'committed', 'duplicate committed');
const dupId = st().selectedIds[0]!;
assert(dupId !== ids[0] && st().mirror!.entities[dupId]!.name.endsWith('副本'), 'duplicate created copy and selected it');
assert(entityTransform(st().mirror!.entities[dupId]!).position.x === entityTransform(st().mirror!.entities[ids[0]!]!).position.x + 1, 'duplicate offset by +1 x');
// Parent + duplicate subtree.
await st().submit('entity.setParent', { entityId: ids[2]!, parentId: ids[1]! });
st().setSelection([ids[1]!]);
await st().duplicateSelected();
const dupRoot = st().selectedIds[0]!;
const dupChildren = Object.values(st().mirror!.entities).filter((e) => e.parentId === dupRoot);
assert(dupChildren.length === 1, 'duplicate clones subtree children');
// Align: three entities at x=1,4,3 -> align x center => all x=8/3 snapped to grid 0.5 => 2.5
await st().submit('entity.setParent', { entityId: ids[2]!, parentId: null });
st().setSelection(ids);
await st().commitTransforms(ids.map((id, i) => ({ entityId: id, transform: { position: { x: [1, 4, 3][i]!, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } } })));
const revA = st().revision;
const al = await st().alignSelected('x', 'center');
assert(al?.status === 'committed', 'align committed');
assert(st().revision === revA + 1, 'align is one transaction');
const xs = ids.map((id) => entityTransform(st().mirror!.entities[id]!).position.x);
assert(xs.every((x) => Math.abs(x - 2.5) < 1e-9), `align center snapped to grid (xs=${xs.join(',')})`);
// Delete multi with locked skip (M9-T36 five rules).
await st().setEntityFlags([ids[0]!], { locked: true });
const lockedBytes = JSON.stringify(st().mirror!.entities[ids[0]!]);
st().setSelection(ids);
const revDel = st().revision;
const del = await st().deleteSelected();
assert(del?.status === 'committed', 'delete selected committed');
assert(st().revision === revDel + 1, 'batch delete is one atomic transaction');
assert(st().mirror!.entities[ids[0]!] !== undefined, 'locked entity survives delete');
assert(st().mirror!.entities[ids[1]!] === undefined && st().mirror!.entities[ids[2]!] === undefined, 'unlocked selected deleted');
// Rule 4: structured report distinguishes deleted vs skipped with reasons.
const rep = st().lastBatchDelete!;
assert(rep.deleted.length === 2 && rep.skipped.length === 1 && rep.skipped[0]!.id === ids[0] && rep.skipped[0]!.reason === 'locked', 'batch delete report distinguishes deleted/skipped');
assert(st().lastResult.includes('锁定'), 'batch delete message names skip reason');
await st().undo();
assert(st().mirror!.entities[ids[1]!] !== undefined, 'undo restores deleted entities');
// Rule 5: undo restores only the deleted; the locked entity is byte-identical.
assert(JSON.stringify(st().mirror!.entities[ids[0]!]) === lockedBytes, 'locked entity byte-identical after delete+undo');
await st().setEntityFlags([ids[0]!], { locked: false });
// Locked-descendant: parent with locked child is skipped entirely.
await st().submit('entity.setParent', { entityId: ids[2]!, parentId: ids[1]! });
await st().setEntityFlags([ids[2]!], { locked: true });
st().setSelection([ids[1]!]);
const revLD = st().revision;
const ld = await st().deleteSelected();
assert(ld?.status === 'rejected', 'delete of root with locked descendant rejected');
assert(st().revision === revLD, 'locked-descendant delete changes nothing');
assert(st().lastBatchDelete!.skipped[0]!.reason === 'locked-descendant', 'locked-descendant reason reported');
assert(st().mirror!.entities[ids[1]!] !== undefined && st().mirror!.entities[ids[2]!] !== undefined, 'parent and locked child both survive');
await st().setEntityFlags([ids[2]!], { locked: false });
await st().submit('entity.setParent', { entityId: ids[2]!, parentId: null });

// --- Unit 6: prefab flow via editor store ---------------------------------
const src = await st().submit('entity.create', { name: 'M9-PrefabSrc' });
assert(src.status === 'committed', 'prefab source created');
const srcId = Object.values(st().mirror!.entities).find((e) => e.name === 'M9-PrefabSrc')!.id;
await st().setComponentField([srcId], 'MeshRenderer', 'material', 'stone');
const defR = await st().definePrefab(srcId, 'M9 House');
assert(defR.status === 'committed', 'prefab defined');
const prefabId = Object.keys(st().mirror!.settings['prefabs'] as Record<string, unknown>)[0]!;
const instR = await st().instantiatePrefab(prefabId);
assert(instR.status === 'committed', 'prefab instantiated');
const instId = st().selectedIds[0]!;
assert(st().mirror!.entities[instId]!.components['MeshRenderer']!['material'] === 'stone', 'instance inherits template material');
// Inspector edit on instance member routes to override.
const ov = await st().setComponentField([instId], 'MeshRenderer', 'material', 'wood');
assert(ov.status === 'committed', 'member edit committed as override');
const pi = st().mirror!.entities[instId]!.components['PrefabInstance']!;
assert(((pi['overrides'] as Record<string, Record<string, Record<string, unknown>>>)[srcId]!['MeshRenderer']!['material']) === 'wood', 'override recorded on instance');
// Update prefab from source: template material -> brick; override survives.
await st().setComponentField([srcId], 'MeshRenderer', 'material', 'brick');
const up = await st().updatePrefab(prefabId, srcId);
assert(up.status === 'committed', 'prefab update committed');
assert(st().mirror!.entities[instId]!.components['MeshRenderer']!['material'] === 'wood', 'override survives prefab update');
const rv = await st().revertPrefabOverride(instId, srcId, 'MeshRenderer', 'material');
assert(rv.status === 'committed', 'revert override committed');
assert(st().mirror!.entities[instId]!.components['MeshRenderer']!['material'] === 'brick', 'revert restores updated template value');

// --- Unit 7: presets + runtime params + modes ------------------------------
await st().setSceneSetting('runtime', { walkSpeed: 6.5, sprintMultiplier: 2 });
const ps = await st().savePreset('M9 Fast');
assert(ps.status === 'committed', 'preset saved');
const presetId = Object.keys(st().mirror!.settings['presets'] as Record<string, unknown>)[0]!;
await st().setSceneSetting('runtime', { walkSpeed: 1 });
assert((st().mirror!.settings['runtime'] as { walkSpeed: number }).walkSpeed === 1, 'runtime param changed');
const pa = await st().applyPreset(presetId);
assert(pa.status === 'committed', 'preset applied');
assert((st().mirror!.settings['runtime'] as { walkSpeed: number }).walkSpeed === 6.5, 'preset restores runtime params');
await st().setSceneSetting('playerConfig', { sensitivity: 1.4, quality: 'medium', showHud: true });
assert((st().mirror!.settings['playerConfig'] as { quality: string }).quality === 'medium', 'player config authored');
// Player mode: every edit path rejected, revision frozen.
st().setMode('player');
const revMode = st().revision;
for (const attempt of [
  () => st().submit('entity.create', { name: 'Nope' }),
  () => st().setComponentField([ids[0]!], 'Transform', 'position', { x: 0, y: 0, z: 0 }),
  () => st().applyPreset(presetId),
  () => st().deleteSelected(),
]) {
  const r = await attempt();
  assert(r !== null && r.status === 'rejected', 'player mode rejects edit attempt');
}
assert(st().revision === revMode, 'player mode leaves revision frozen across all edit paths');
st().setMode('developer');
const pd = await st().deletePreset(presetId);
assert(pd.status === 'committed', 'preset deleted');

// --- Unit 8: JSON config + MOD ---------------------------------------------
const exported = {
  settings: structuredClone(st().mirror!.settings),
  entities: Object.values(st().mirror!.entities).map((e) => structuredClone(e)),
};
const imp = await st().importSceneConfig({
  settings: { runtime: { walkSpeed: 11 }, futureSetting: { a: [1] } },
  entities: [{ id: 'm9-imported', name: 'Imported', parentId: null, tags: [], futureField: 'yes', components: { MeshRenderer: { primitive: 'sphere', material: 'stone' } } }],
});
assert(imp.status === 'committed', 'config import committed');
assert(st().mirror!.entities['m9-imported']!['futureField'] === 'yes', 'unknown entity field preserved on import');
assert((st().mirror!.settings['futureSetting'] as { a: number[] }).a[0] === 1, 'unknown setting preserved');
const modR = await st().installMod({
  id: 'm9-speed', name: 'M9 Speed', version: '1.0.0',
  settings: { runtime: { walkSpeed: 15 } },
  templates: [{ name: 'Turret', components: { MeshRenderer: { primitive: 'cylinder', material: 'stone' } } }],
});
assert(modR.status === 'committed', 'mod installed');
const tpl = await st().instantiateModTemplate('m9-speed', 'Turret');
assert(tpl.status === 'committed', 'mod template instantiated');
const tplId = st().selectedIds[0]!;
assert(st().mirror!.entities[tplId]!.components['MeshRenderer']!['primitive'] === 'cylinder', 'template components applied');
await st().setModEnabled('m9-speed', false);
const tpl2 = await st().instantiateModTemplate('m9-speed', 'Turret');
assert(tpl2.status === 'rejected', 'disabled mod cannot instantiate templates');
await st().uninstallMod('m9-speed');
assert((st().mirror!.settings['mods'] as Record<string, unknown>)['m9-speed'] === undefined, 'mod uninstalled');
void exported;

// --- Bridge#7 gates: relative transform, rotated-parent align, player undo --
{
  const stt = { get mirror() { return st().mirror; }, get revision() { return st().revision; } };
  const posOf = (id: string) => (st().mirror!.entities[id]!.components['Transform']!['position'] as { x: number; y: number; z: number });
  const beforeA = { ...posOf(ids[0]!) };
  const beforeB = { ...posOf(ids[1]!) };
  st().setSelection([ids[0]!, ids[1]!]);
  st().beginGizmo();
  const preview: Record<string, { position: { x: number; y: number; z: number }; rotation: { x: number; y: number; z: number }; scale: { x: number; y: number; z: number } }> = {};
  for (const id of [ids[0]!, ids[1]!]) {
    const cur = posOf(id);
    preview[id] = { position: { x: cur.x + 4, y: cur.y, z: cur.z - 2 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } };
  }
  st().updateGizmo(preview);
  const gc = await st().commitGizmo();
  assert(gc !== null && gc.status === 'committed', 'multi-select gizmo commit');
  const offBefore = Math.hypot(beforeB.x - beforeA.x, beforeB.z - beforeA.z);
  const offAfter = Math.hypot(posOf(ids[1]!).x - posOf(ids[0]!).x, posOf(ids[1]!).z - posOf(ids[0]!).z);
  assert(Math.abs(offBefore - offAfter) < 1e-6, 'multi-select relative offset preserved');
  // Rotated parent: child world X aligns with a root entity's world X.
  const mk = async (name: string): Promise<string> => {
    const r = await st().submit('entity.create', { name });
    assert(r.status === 'committed', `create ${name}`);
    return Object.values(st().mirror!.entities).find((e) => e.name === name)!.id;
  };
  const parent = await mk('RotParent');
  const child = await mk('RotChild');
  await st().setComponentField([parent], 'Transform', 'rotation', { x: 0, y: 90, z: 0 });
  st().setSelection([child]);
  await st().reparentSelected(parent);
  await st().setComponentField([child], 'Transform', 'position', { x: 6, y: 0, z: 0 });
  const anchor = await mk('AlignAnchor');
  await st().setComponentField([anchor], 'Transform', 'position', { x: 10, y: 0, z: 0 });
  const { worldMatrixOf, applyToPoint } = await import('../apps/editor/src/transformMath.js');
  const worldX = (id: string) => applyToPoint(worldMatrixOf(id, st().mirror!.entities, (e) => {
    const tr = e.components['Transform']!;
    return { position: tr['position'] as { x: number; y: number; z: number }, rotation: tr['rotation'] as { x: number; y: number; z: number }, scale: tr['scale'] as { x: number; y: number; z: number } };
  }), { x: 0, y: 0, z: 0 }).x;
  assert(Math.abs(worldX(child) - 0) < 1e-6, 'rotated parent maps child local +X to world Z');
  st().setSelection([child, anchor]);
  const al = await st().alignSelected('x', 'max');
  assert(al !== null && al.status === 'committed', 'align under rotated parent commits');
  assert(Math.abs(worldX(child) - worldX(anchor)) < 1e-4, 'world X aligned under rotated parent');
  // Player mode: undo/redo are inert.
  st().setMode('player');
  const revP = st().revision;
  await st().undo();
  await st().redo();
  assert(st().revision === revP, 'player mode undo/redo do not change revision');
  st().setMode('developer');
}

// Save/close/reopen consistency.
const sceneId = st().sceneId!;
const hashBefore = JSON.stringify(st().mirror!.entities[ids[1]!]!.components);
await st().closeScene();
await st().openScene(sceneId);
assert(JSON.stringify(st().mirror!.entities[ids[1]!]!.components) === hashBefore, 'reopen preserves committed transforms');
await st().closeScene();

console.log('E2E M9 PASS');
