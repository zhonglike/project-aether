// G1 RPG data panel: database editing (classes/items/skills/
// enemies/quests/shops/dialogues), actor authoring with a derived
// -stat preview, and NPC/enemy component authoring. Every author
// -state change goes through M0 (rpg.setDatabase / rpg.setActor /
// component.set); the stat preview is the pure deriveStats
// function over current state and writes nothing.
import { useEffect, useMemo, useState } from 'react';
import { Badge, Button, Checkbox, NumberInput, SectionTitle, Select, TextInput, t, useI18n, useToast } from '@aether/editor-ui';
import {
  deriveStats, type RpgActorData, type RpgDatabase, type RpgWorldState,
} from '@aether/engine-core';
import { useEditor } from './store.js';

type Authored = (type: string, params: Record<string, unknown>) => Promise<boolean>;

const STAT_KEYS = ['maxHp', 'maxMp', 'atk', 'def', 'mag', 'spd', 'luk'] as const;

function starterDatabase(): RpgDatabase {
  const stats = { maxHp: 30, maxMp: 10, atk: 8, def: 4, mag: 6, spd: 6, luk: 5 };
  const growth = { maxHp: 6, maxMp: 2, atk: 2, def: 1, mag: 1, spd: 1, luk: 0 };
  return {
    classes: [
      { id: 'hero', name: 'Hero', base: stats, growth, xpBase: 20, xpGrowthPct: 50, maxLevel: 20, skillPointsPerLevel: 1 },
    ],
    items: [
      { id: 'potion', name: 'Potion', kind: 'consumable', price: 10, sellable: true, stackable: true, maxStack: 99, effects: [{ kind: 'healHp', amount: 20 }] },
      { id: 'sword', name: 'Sword', kind: 'equipment', slot: 'weapon', price: 50, sellable: true, stackable: false, maxStack: 1, mods: { flat: { atk: 5 } } },
    ],
    skills: [
      { id: 'fire', name: 'Fire', mpCost: 4, kind: 'damage', power: 140, stat: 'mag', target: 'enemy', unlockLevel: 1, pointCost: 1 },
    ],
    enemies: [
      { id: 'slime', name: 'Slime', level: 1, stats: { maxHp: 18, maxMp: 0, atk: 5, def: 2, mag: 2, spd: 4, luk: 2 }, xpReward: 12, goldReward: 6, skills: [], ai: 'aggressive', drops: [{ itemId: 'potion', chancePct: 50, count: 1 }] },
    ],
    quests: [
      {
        id: 'slime-trouble', title: 'Slime Trouble',
        objectives: [{ kind: 'kill', targetId: 'slime', count: 2 }],
        rewards: { xp: 20, gold: 25, items: [{ itemId: 'potion', count: 1 }] },
      },
    ],
    shops: [
      { id: 'shop', name: 'General Store', sellRatePct: 50, stock: [{ itemId: 'potion', stock: null }, { itemId: 'sword', stock: 1 }] },
    ],
    dialogues: [
      {
        id: 'elder', startNode: 'greet',
        nodes: [
          { id: 'greet', speaker: 'Elder', text: 'Slimes trouble our village. Will you help?', choices: [
            { text: 'Accept quest', effects: [{ kind: 'acceptQuest', questId: 'slime-trouble' }], next: 'bye' },
            { text: 'Turn in quest', condition: { kind: 'questStatus', questId: 'slime-trouble', status: 'readyToTurnIn' }, effects: [{ kind: 'turnInQuest', questId: 'slime-trouble' }], next: 'bye' },
            { text: 'Farewell', next: 'bye' },
          ] },
          { id: 'bye', speaker: 'Elder', text: 'Safe travels.' },
        ],
      },
    ],
  };
}

export function RpgPanel() {
  useI18n();
  const toast = useToast();
  const selectedId = useEditor((s) => s.selectedEntityId);
  const mirror = useEditor((s) => s.mirror);
  const submit = useEditor((s) => s.submit);

  const world = mirror?.settings?.['rpg'] as RpgWorldState | undefined;
  const db = world?.database ?? null;
  const enabled = world?.enabled === true;

  const authored: Authored = async (type, params) => {
    const r = await submit(type, params);
    if (r.status !== 'committed') toast.push(r.message ?? t('rpg.rejected'));
    return r.status === 'committed';
  };

  const instanceCount = world ? Object.values(world.instances).filter((i) => i.status === 'active').length : 0;

  return (
    <div style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 14 }}>
      <SectionTitle>{t('panel.rpg')}</SectionTitle>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        <Badge tone={enabled ? 'success' : 'default'}>{enabled ? t('rpg.enabled') : t('rpg.disabled')}</Badge>
        {db && <Badge>{t('rpg.instances')}: {instanceCount}</Badge>}
        {world && <Badge>{t('rpg.ledger')}: {world.ledger.length}</Badge>}
      </div>
      {!db ? (
        <div>
          <p style={{ fontSize: 13 }}>{t('rpg.noDatabase')}</p>
          <Button onClick={() => void authored('rpg.setDatabase', { database: starterDatabase() })}>{t('rpg.createStarter')}</Button>
        </div>
      ) : (
        <>
          <DatabaseSection db={db} authored={authored} />
          <ActorSection db={db} world={world!} mirror={mirror} authored={authored} />
          <NpcEnemySection db={db} mirror={mirror} selectedId={selectedId} authored={authored} />
        </>
      )}
    </div>
  );
}

function NumField({ label, value, onChange }: { label: string; value: number; onChange: (v: number) => void }) {
  return (
    <label style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8, fontSize: 12 }}>
      <span>{label}</span>
      <NumberInput value={value} onChange={onChange} step={1} />
    </label>
  );
}

function DatabaseSection({ db, authored }: { db: RpgDatabase; authored: Authored }) {
  const [draft, setDraft] = useState<RpgDatabase>(() => structuredClone(db));
  const [section, setSection] = useState<'classes' | 'items' | 'skills' | 'enemies' | 'quests' | 'shops' | 'dialogues'>('items');
  const [sel, setSel] = useState<string>('');
  const [dirty, setDirty] = useState(false);
  useEffect(() => { setDraft(structuredClone(db)); setDirty(false); }, [db]);

  const list = draft[section] as { id: string }[];
  const ids = list.map((e) => e.id);
  const currentId = sel && ids.includes(sel) ? sel : ids[0] ?? '';
  const current = list.find((e) => e.id === currentId) as Record<string, unknown> | undefined;

  const patch = (fn: (d: RpgDatabase) => void) => {
    setDraft((prev) => { const next = structuredClone(prev); fn(next); return next; });
    setDirty(true);
  };
  const setField = (field: string, value: unknown) => {
    if (!currentId) return;
    patch((d) => {
      const entry = (d[section] as { id: string }[]).find((e) => e.id === currentId) as Record<string, unknown> | undefined;
      if (entry) entry[field] = value;
    });
  };
  const addEntry = () => {
    const base = `new-${section.slice(0, -1)}`;
    let id = base; let n = 1;
    while (ids.includes(id)) { n++; id = `${base}-${n}`; }
    patch((d) => {
      if (section === 'classes') d.classes.push({ id, name: id, base: { maxHp: 20, maxMp: 5, atk: 5, def: 3, mag: 3, spd: 5, luk: 3 }, growth: { maxHp: 4, maxMp: 1, atk: 1, def: 1, mag: 1, spd: 0, luk: 0 }, xpBase: 20, xpGrowthPct: 50, maxLevel: 20, skillPointsPerLevel: 1 });
      else if (section === 'items') d.items.push({ id, name: id, kind: 'material', price: 5, sellable: true, stackable: true, maxStack: 99 });
      else if (section === 'skills') d.skills.push({ id, name: id, mpCost: 3, kind: 'damage', power: 120, stat: 'atk', target: 'enemy', unlockLevel: 1, pointCost: 1 });
      else if (section === 'enemies') d.enemies.push({ id, name: id, level: 1, stats: { maxHp: 15, maxMp: 0, atk: 4, def: 2, mag: 2, spd: 4, luk: 2 }, xpReward: 8, goldReward: 4, skills: [], ai: 'aggressive', drops: [] });
      else if (section === 'quests') d.quests.push({ id, title: id, objectives: [{ kind: 'kill', targetId: d.enemies[0]?.id ?? '', count: 1 }], rewards: { xp: 10, gold: 10, items: [] } });
      else if (section === 'shops') d.shops.push({ id, name: id, sellRatePct: 50, stock: [] });
      else d.dialogues.push({ id, startNode: 'start', nodes: [{ id: 'start', speaker: '', text: '' }] });
    });
    setSel(id);
  };
  const deleteEntry = () => {
    if (!currentId) return;
    patch((d) => {
      const arr = d[section] as { id: string }[];
      const idx = arr.findIndex((e) => e.id === currentId);
      if (idx >= 0) arr.splice(idx, 1);
    });
    setSel('');
  };

  const num = (field: string) => (typeof current?.[field] === 'number' ? current[field] as number : 0);
  const str = (field: string) => (typeof current?.[field] === 'string' ? current[field] as string : '');

  return (
    <div>
      <SectionTitle>{t('rpg.database')}</SectionTitle>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', margin: '6px 0' }}>
        {(['classes', 'items', 'skills', 'enemies', 'quests', 'shops', 'dialogues'] as const).map((s) => (
          <Button key={s} variant={section === s ? 'primary' : 'default'} onClick={() => { setSection(s); setSel(''); }}>{t(`rpg.section.${s}`)}</Button>
        ))}
      </div>
      <div style={{ display: 'flex', gap: 6, margin: '6px 0' }}>
        <Select value={currentId} onChange={setSel} options={ids.map((id) => ({ value: id, label: id }))} ariaLabel={t('rpg.entry')} />
        <Button onClick={addEntry}>{t('rpg.add')}</Button>
        <Button onClick={deleteEntry} disabled={!currentId}>{t('rpg.delete')}</Button>
      </div>
      {current && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          {section !== 'dialogues' && (
            <TextInput value={str(section === 'quests' ? 'title' : 'name')} onChange={(v) => setField(section === 'quests' ? 'title' : 'name', v)} ariaLabel={t('rpg.name')} />
          )}
          {section === 'classes' && (
            <>
              <NumField label="xpBase" value={num('xpBase')} onChange={(v) => setField('xpBase', v)} />
              <NumField label="xpGrowthPct" value={num('xpGrowthPct')} onChange={(v) => setField('xpGrowthPct', v)} />
              <NumField label="maxLevel" value={num('maxLevel')} onChange={(v) => setField('maxLevel', v)} />
              {STAT_KEYS.map((k) => (
                <NumField key={k} label={`base.${k}`} value={(current['base'] as unknown as Record<string, number>)[k] ?? 0}
                  onChange={(v) => patch((d) => { (d.classes.find((c) => c.id === currentId)!.base as unknown as Record<string, number>)[k] = v; })} />
              ))}
            </>
          )}
          {section === 'items' && (
            <>
              <Select value={str('kind')} onChange={(v) => setField('kind', v)} options={[
                { value: 'consumable', label: t('rpg.kind.consumable') },
                { value: 'equipment', label: t('rpg.kind.equipment') },
                { value: 'material', label: t('rpg.kind.material') },
                { value: 'key', label: t('rpg.kind.key') },
              ]} ariaLabel={t('rpg.kind')} />
              {str('kind') === 'equipment' && (
                <Select value={str('slot') || 'weapon'} onChange={(v) => setField('slot', v)} options={[
                  { value: 'weapon', label: t('rpg.slot.weapon') },
                  { value: 'armor', label: t('rpg.slot.armor') },
                  { value: 'accessory', label: t('rpg.slot.accessory') },
                ]} ariaLabel={t('rpg.slot')} />
              )}
              <NumField label={t('rpg.price')} value={num('price')} onChange={(v) => setField('price', v)} />
              <NumField label="maxStack" value={num('maxStack')} onChange={(v) => setField('maxStack', v)} />
              <Checkbox checked={current['sellable'] === true} onChange={(v) => setField('sellable', v)} label={t('rpg.sellable')} />
              <Checkbox checked={current['stackable'] === true} onChange={(v) => setField('stackable', v)} label={t('rpg.stackable')} />
            </>
          )}
          {section === 'skills' && (
            <>
              <NumField label="mpCost" value={num('mpCost')} onChange={(v) => setField('mpCost', v)} />
              <NumField label="power" value={num('power')} onChange={(v) => setField('power', v)} />
              <Select value={str('kind')} onChange={(v) => setField('kind', v)} options={[
                { value: 'damage', label: t('rpg.skillKind.damage') },
                { value: 'heal', label: t('rpg.skillKind.heal') },
                { value: 'status', label: t('rpg.skillKind.status') },
              ]} ariaLabel={t('rpg.kind')} />
              <Select value={str('stat')} onChange={(v) => setField('stat', v)} options={[
                { value: 'atk', label: 'ATK' },
                { value: 'mag', label: 'MAG' },
              ]} ariaLabel="stat" />
              <Select value={str('target')} onChange={(v) => setField('target', v)} options={[
                { value: 'enemy', label: t('rpg.target.enemy') },
                { value: 'ally', label: t('rpg.target.ally') },
                { value: 'self', label: t('rpg.target.self') },
                { value: 'allEnemies', label: t('rpg.target.allEnemies') },
              ]} ariaLabel={t('rpg.target')} />
            </>
          )}
          {section === 'enemies' && (
            <>
              <NumField label={t('rpg.levelLabel')} value={num('level')} onChange={(v) => setField('level', v)} />
              <NumField label="XP" value={num('xpReward')} onChange={(v) => setField('xpReward', v)} />
              <NumField label={t('rpg.gold')} value={num('goldReward')} onChange={(v) => setField('goldReward', v)} />
              <Select value={str('ai')} onChange={(v) => setField('ai', v)} options={[
                { value: 'aggressive', label: t('rpg.behavior.aggressive') },
                { value: 'cautious', label: t('rpg.behavior.cautious') },
                { value: 'support', label: t('rpg.behavior.support') },
              ]} ariaLabel={t('rpg.behavior')} />
              {STAT_KEYS.map((k) => (
                <NumField key={k} label={`stats.${k}`} value={(current['stats'] as unknown as Record<string, number>)[k] ?? 0}
                  onChange={(v) => patch((d) => { (d.enemies.find((e) => e.id === currentId)!.stats as unknown as Record<string, number>)[k] = v; })} />
              ))}
            </>
          )}
          {section === 'quests' && (
            <>
              {((current['objectives'] as { kind: string; targetId: string; count: number }[]) ?? []).map((o, i) => (
                <div key={i} style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  <Select value={o.kind} onChange={(v) => patch((d) => { d.quests.find((q) => q.id === currentId)!.objectives[i]!.kind = v as never; })} options={[
                    { value: 'kill', label: t('rpg.objective.kill') },
                    { value: 'collect', label: t('rpg.objective.collect') },
                    { value: 'talk', label: t('rpg.objective.talk') },
                    { value: 'reach', label: t('rpg.objective.reach') },
                  ]} ariaLabel={t('rpg.objective')} />
                  <TextInput value={o.targetId} onChange={(v) => patch((d) => { d.quests.find((q) => q.id === currentId)!.objectives[i]!.targetId = v; })} ariaLabel={t('rpg.targetId')} />
                  <NumberInput value={o.count} onChange={(v) => patch((d) => { d.quests.find((q) => q.id === currentId)!.objectives[i]!.count = v; })} step={1} />
                </div>
              ))}
              <NumField label={`${t('rpg.reward')} XP`} value={(current['rewards'] as { xp: number }).xp}
                onChange={(v) => patch((d) => { d.quests.find((q) => q.id === currentId)!.rewards.xp = v; })} />
              <NumField label={`${t('rpg.reward')} ${t('rpg.gold')}`} value={(current['rewards'] as { gold: number }).gold}
                onChange={(v) => patch((d) => { d.quests.find((q) => q.id === currentId)!.rewards.gold = v; })} />
            </>
          )}
          {section === 'shops' && (
            <>
              <NumField label="sellRatePct" value={num('sellRatePct')} onChange={(v) => setField('sellRatePct', v)} />
              {((current['stock'] as { itemId: string; stock: number | null }[]) ?? []).map((s, i) => (
                <div key={i} style={{ display: 'flex', gap: 6, alignItems: 'center' }}>
                  <Select value={s.itemId} onChange={(v) => patch((d) => { d.shops.find((sh) => sh.id === currentId)!.stock[i]!.itemId = v; })}
                    options={draft.items.map((i) => ({ value: i.id, label: i.id }))} ariaLabel={t('rpg.item')} />
                  <NumberInput value={s.stock ?? -1} onChange={(v) => patch((d) => { d.shops.find((sh) => sh.id === currentId)!.stock[i]!.stock = v < 0 ? null : v; })} step={1} />
                  <span style={{ fontSize: 11 }}>{t('rpg.stockHint')}</span>
                </div>
              ))}
              <Button onClick={() => patch((d) => { d.shops.find((sh) => sh.id === currentId)!.stock.push({ itemId: d.items[0]?.id ?? '', stock: null }); })}>{t('rpg.addStock')}</Button>
            </>
          )}
          {section === 'dialogues' && (
            <DialogueEditor draft={draft} dialogueId={currentId} patch={patch} />
          )}
        </div>
      )}
      <div style={{ display: 'flex', gap: 6, marginTop: 8 }}>
        <Button variant="primary" disabled={!dirty} onClick={() => void authored('rpg.setDatabase', { database: draft })}>{t('rpg.saveDatabase')}</Button>
        <Button disabled={!dirty} onClick={() => { setDraft(structuredClone(db)); setDirty(false); }}>{t('rpg.reset')}</Button>
      </div>
    </div>
  );
}

function DialogueEditor({ draft, dialogueId, patch }: { draft: RpgDatabase; dialogueId: string; patch: (fn: (d: RpgDatabase) => void) => void }) {
  const dlg = draft.dialogues.find((d) => d.id === dialogueId);
  if (!dlg) return null;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      {dlg.nodes.map((node, ni) => (
        <div key={node.id} style={{ border: '1px solid var(--aether-border, #ddd)', borderRadius: 6, padding: 6 }}>
          <div style={{ fontSize: 11, opacity: 0.7 }}>{node.id}</div>
          <TextInput value={node.speaker} onChange={(v) => patch((d) => { d.dialogues.find((x) => x.id === dialogueId)!.nodes[ni]!.speaker = v; })} ariaLabel={t('rpg.speaker')} />
          <TextInput value={node.text} onChange={(v) => patch((d) => { d.dialogues.find((x) => x.id === dialogueId)!.nodes[ni]!.text = v; })} ariaLabel={t('rpg.text')} />
          {(node.choices ?? []).map((c, ci) => (
            <div key={ci} style={{ display: 'flex', gap: 6, marginTop: 4 }}>
              <TextInput value={c.text} onChange={(v) => patch((d) => { d.dialogues.find((x) => x.id === dialogueId)!.nodes[ni]!.choices![ci]!.text = v; })} ariaLabel={t('rpg.choice')} />
              <Select
                value={(c.effects?.[0]?.kind ?? 'none')}
                onChange={(v) => patch((d) => {
                  const choice = d.dialogues.find((x) => x.id === dialogueId)!.nodes[ni]!.choices![ci]!;
                  if (v === 'none') choice.effects = [];
                  else if (v === 'acceptQuest' || v === 'turnInQuest') choice.effects = [{ kind: v, questId: d.quests[0]?.id ?? '' } as never];
                  else if (v === 'openShop') choice.effects = [{ kind: 'openShop', shopId: d.shops[0]?.id ?? '' } as never];
                  else if (v === 'setFlag') choice.effects = [{ kind: 'setFlag', flag: 'game-complete', value: true } as never];
                  else if (v === 'rest') choice.effects = [{ kind: 'rest', cost: 10 } as never];
                })}
                options={[
                  { value: 'none', label: t('rpg.effect.none') },
                  { value: 'acceptQuest', label: t('rpg.effect.acceptQuest') },
                  { value: 'turnInQuest', label: t('rpg.effect.turnInQuest') },
                  { value: 'openShop', label: t('rpg.effect.openShop') },
                  { value: 'setFlag', label: t('rpg.effect.setFlag') },
                  { value: 'rest', label: t('rpg.effect.rest') },
                ]}
                ariaLabel={t('rpg.effect')}
              />
            </div>
          ))}
        </div>
      ))}
      <Button onClick={() => patch((d) => {
        const nodes = d.dialogues.find((x) => x.id === dialogueId)!.nodes;
        nodes.push({ id: `node-${nodes.length + 1}`, speaker: '', text: '' });
      })}>{t('rpg.addNode')}</Button>
    </div>
  );
}

function ActorSection({ db, world, mirror, authored }: {
  db: RpgDatabase; world: RpgWorldState;
  mirror: { entities: Record<string, { id: string; name: string; components: Record<string, unknown> }> } | null;
  authored: Authored;
}) {
  const entities = useMemo(() => Object.values(mirror?.entities ?? {}), [mirror]);
  const actorEntities = entities.filter((e) => e.components['RpgActor']);
  const [entityId, setEntityId] = useState(actorEntities[0]?.id ?? entities[0]?.id ?? '');
  const existing = (mirror?.entities[entityId]?.components['RpgActor'] ?? null) as RpgActorData | null;
  const [classId, setClassId] = useState(existing?.classId ?? db.classes[0]?.id ?? '');
  const [level, setLevel] = useState(existing?.level ?? 1);
  const [gold, setGold] = useState(existing?.gold ?? 0);
  const [capacity, setCapacity] = useState(existing?.capacity ?? 10);
  const [storageCapacity, setStorageCapacity] = useState(existing?.storageCapacity ?? 10);
  useEffect(() => {
    if (existing) {
      setClassId(existing.classId); setLevel(existing.level); setGold(existing.gold);
      setCapacity(existing.capacity); setStorageCapacity(existing.storageCapacity);
    }
  }, [entityId]); // eslint-disable-line react-hooks/exhaustive-deps

  const preview = useMemo(() => {
    if (!entityId || !db.classes.some((c) => c.id === classId)) return null;
    const base: RpgActorData = existing ?? ({
      classId, level, xp: 0, hp: 1, mp: 0, gold, capacity, storageCapacity,
      learnedSkills: [], skillPoints: 0, quests: {}, flags: {}, statusEffects: [], battleSeq: 0,
    } as RpgActorData);
    const actor: RpgActorData = { ...base, classId, level, gold, capacity, storageCapacity };
    try { return deriveStats(db, world, entityId, actor); } catch { return null; }
  }, [db, world, entityId, classId, level, gold, capacity, storageCapacity, existing]);

  return (
    <div>
      <SectionTitle>{t('rpg.actor')}</SectionTitle>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 6 }}>
        <Select value={entityId} onChange={setEntityId} options={entities.map((e) => ({ value: e.id, label: `${e.name} (${e.id})` }))} ariaLabel={t('rpg.entity')} />
        <Select value={classId} onChange={setClassId} options={db.classes.map((c) => ({ value: c.id, label: c.name }))} ariaLabel={t('rpg.class')} />
        <NumField label={t('rpg.levelLabel')} value={level} onChange={setLevel} />
        <NumField label={t('rpg.gold')} value={gold} onChange={setGold} />
        <NumField label={t('rpg.capacity')} value={capacity} onChange={setCapacity} />
        <NumField label={t('rpg.storageCapacity')} value={storageCapacity} onChange={setStorageCapacity} />
        {preview && (
          <div style={{ fontSize: 12 }}>
            <div style={{ fontWeight: 600 }}>{t('rpg.derivedPreview')}</div>
            {STAT_KEYS.map((k) => <span key={k} style={{ marginRight: 8 }}>{k} {preview[k]}</span>)}
          </div>
        )}
        <Button variant="primary" disabled={!entityId} onClick={() => void authored('rpg.setActor', {
          entityId, classId, level, gold, capacity, storageCapacity,
        })}>{t('rpg.applyActor')}</Button>
      </div>
    </div>
  );
}

function NpcEnemySection({ db, mirror, selectedId, authored }: {
  db: RpgDatabase;
  mirror: { entities: Record<string, { id: string; name: string; components: Record<string, Record<string, unknown>> }> } | null;
  selectedId: string | null;
  authored: Authored;
}) {
  const entity = selectedId ? mirror?.entities[selectedId] : undefined;
  const npc = entity?.components['RpgNpc'];
  const enemy = entity?.components['RpgEnemy'];
  const [displayName, setDisplayName] = useState('');
  const [dialogueId, setDialogueId] = useState('');
  const [shopId, setShopId] = useState('');
  const [innCost, setInnCost] = useState(0);
  const [enemyDefId, setEnemyDefId] = useState('');
  const [groupId, setGroupId] = useState('');
  const [senseRange, setSenseRange] = useState(5);
  const [speed, setSpeed] = useState(2);
  const [respawn, setRespawn] = useState(false);
  const [fleeAllowed, setFleeAllowed] = useState(true);
  useEffect(() => {
    setDisplayName(typeof npc?.['displayName'] === 'string' ? npc['displayName'] as string : '');
    setDialogueId(typeof npc?.['dialogueId'] === 'string' ? npc['dialogueId'] as string : '');
    setShopId(typeof npc?.['shopId'] === 'string' ? npc['shopId'] as string : '');
    setInnCost(typeof npc?.['innCost'] === 'number' ? npc['innCost'] as number : 0);
    setEnemyDefId(typeof enemy?.['enemyDefId'] === 'string' ? enemy['enemyDefId'] as string : '');
    setGroupId(typeof enemy?.['groupId'] === 'string' ? enemy['groupId'] as string : '');
    setSenseRange(typeof enemy?.['senseRange'] === 'number' ? enemy['senseRange'] as number : 5);
    setSpeed(typeof enemy?.['speed'] === 'number' ? enemy['speed'] as number : 2);
    setRespawn(enemy?.['respawn'] === true);
    setFleeAllowed(enemy?.['fleeAllowed'] !== false);
  }, [selectedId]); // eslint-disable-line react-hooks/exhaustive-deps

  if (!entity) return <div style={{ fontSize: 12 }}>{t('rpg.selectEntity')}</div>;
  return (
    <div>
      <SectionTitle>{t('rpg.npcEnemy')}</SectionTitle>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 6 }}>
        <div style={{ fontWeight: 600, fontSize: 13 }}>{t('rpg.npc')}</div>
        <TextInput value={displayName} onChange={setDisplayName} ariaLabel={t('rpg.displayName')} />
        <Select value={dialogueId} onChange={setDialogueId} options={[{ value: '', label: '—' }, ...db.dialogues.map((d) => ({ value: d.id, label: d.id }))]} ariaLabel={t('rpg.dialogue')} />
        <Select value={shopId} onChange={setShopId} options={[{ value: '', label: '—' }, ...db.shops.map((sh) => ({ value: sh.id, label: sh.id }))]} ariaLabel={t('rpg.shop')} />
        <NumField label={t('rpg.innCost')} value={innCost} onChange={setInnCost} />
        <Button onClick={() => void authored('component.set', {
          entityId: entity.id, componentType: 'RpgNpc',
          fields: { displayName, ...(dialogueId ? { dialogueId } : {}), ...(shopId ? { shopId } : {}), innCost },
        })}>{t('rpg.applyNpc')}</Button>
        <div style={{ fontWeight: 600, fontSize: 13, marginTop: 8 }}>{t('rpg.enemy')}</div>
        <Select value={enemyDefId} onChange={setEnemyDefId} options={[{ value: '', label: '—' }, ...db.enemies.map((e) => ({ value: e.id, label: e.name }))]} ariaLabel={t('rpg.enemyDef')} />
        <TextInput value={groupId} onChange={setGroupId} ariaLabel={t('rpg.groupId')} />
        <NumField label={t('rpg.senseRange')} value={senseRange} onChange={setSenseRange} />
        <NumField label={t('rpg.speed')} value={speed} onChange={setSpeed} />
        <Checkbox checked={respawn} onChange={setRespawn} label={t('rpg.respawn')} />
        <Checkbox checked={fleeAllowed} onChange={setFleeAllowed} label={t('rpg.fleeAllowed')} />
        <Button disabled={!enemyDefId} onClick={() => void authored('component.set', {
          entityId: entity.id, componentType: 'RpgEnemy',
          fields: { enemyDefId, groupId: groupId || enemyDefId, behavior: 'chase', senseRange, speed, respawn, fleeAllowed },
        })}>{t('rpg.applyEnemy')}</Button>
      </div>
    </div>
  );
}
