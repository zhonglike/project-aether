// G4 cards data panel: card database editing (cards/decks/rules),
// seat assignment, and a match preview driven through M0 commands
// (cards.startMatch / cards.playCard / cards.attack / cards.endTurn
// / cards.mulligan / cards.concede) with per-seat projection views.
// Every author-state change goes through M0 (cards.setDatabase /
// component.set); the preview reads projections only — the editor
// never writes match state directly. Editor authoring capability
// and player runtime capability are registered separately in the
// capability manifest / G4 report (bridge #35 requirement).
import { useEffect, useMemo, useState } from 'react';
import { Badge, Button, Checkbox, NumberInput, SectionTitle, Select, TextInput, t, useI18n, useToast } from '@aether/editor-ui';
import {
  cardsSeatList, legalActions, projectForViewer,
  type CardDef, type CardsAction, type CardsDatabase, type CardsWorldState,
} from '@aether/engine-core';
import { useEditor } from './store.js';

type Authored = (type: string, params: Record<string, unknown>) => Promise<boolean>;

const EFFECT_KINDS = ['damage', 'heal', 'draw', 'buff', 'summon', 'destroy', 'gainScore', 'gainResource'] as const;
const EFFECT_TARGETS = ['none', 'chosen', 'enemyHero', 'ownHero', 'selfMinion', 'allEnemyMinions', 'allOwnMinions', 'allMinions', 'randomEnemyMinion', 'randomMinion'] as const;

function starterDatabase(): CardsDatabase {
  return {
    cards: [
      { id: 'recruit', name: 'Recruit', kind: 'minion', cost: 1, attack: 2, health: 1, effects: [], text: '', artSeed: 1 },
      { id: 'guard', name: 'Guard', kind: 'minion', cost: 2, attack: 1, health: 4, keywords: ['taunt'], effects: [], text: 'Taunt.', artSeed: 2 },
      { id: 'bolt', name: 'Bolt', kind: 'spell', cost: 1, effects: [{ kind: 'damage', amount: 3, target: 'chosen' }], text: 'Deal 3 damage to any target.', artSeed: 3 },
      { id: 'insight', name: 'Insight', kind: 'spell', cost: 2, effects: [{ kind: 'draw', amount: 2, target: 'none' }], text: 'Draw 2 cards.', artSeed: 4 },
    ],
    decks: [
      { id: 'starter-a', name: 'Starter A', cards: [{ cardId: 'recruit', count: 6 }, { cardId: 'guard', count: 4 }, { cardId: 'bolt', count: 4 }, { cardId: 'insight', count: 3 }] },
      { id: 'starter-b', name: 'Starter B', cards: [{ cardId: 'recruit', count: 5 }, { cardId: 'guard', count: 5 }, { cardId: 'bolt', count: 4 }, { cardId: 'insight', count: 3 }] },
    ],
    rules: {
      startingHealth: 20, startingHand: 3, maxHand: 10,
      resourceStart: 1, resourceGainPerTurn: 1, resourceMax: 10,
      drawPerTurn: 1, maxBoard: 7, fatigueDamage: 1,
      winCondition: { kind: 'heroHealth' }, mulligan: true, maxTurns: 60,
    },
  };
}

export function CardsPanel() {
  useI18n();
  const toast = useToast();
  const selectedId = useEditor((s) => s.selectedEntityId);
  const mirror = useEditor((s) => s.mirror);
  const submit = useEditor((s) => s.submit);

  const world = mirror?.settings?.['cards'] as CardsWorldState | undefined;
  const db = world?.database ?? null;
  const enabled = world?.enabled === true;

  const authored: Authored = async (type, params) => {
    const r = await submit(type, params);
    if (r.status !== 'committed') toast.push(r.message ?? t('cards.rejected'));
    return r.status === 'committed';
  };

  return (
    <div style={{ padding: 12, display: 'flex', flexDirection: 'column', gap: 14 }}>
      <SectionTitle>{t('panel.cards')}</SectionTitle>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
        <Badge tone={enabled ? 'success' : 'default'}>{enabled ? t('cards.enabled') : t('cards.disabled')}</Badge>
        {db && <Badge>{t('cards.cardsCount')}: {db.cards.length}</Badge>}
        {world?.match && <Badge>{t('cards.match')}: {world.match.finished ? t('cards.finished') : `${t('cards.turn')} ${world.match.turnNumber}`}</Badge>}
      </div>
      {!db ? (
        <div>
          <p style={{ fontSize: 13 }}>{t('cards.noDatabase')}</p>
          <Button onClick={() => void authored('cards.setDatabase', { database: starterDatabase() })}>{t('cards.createStarter')}</Button>
        </div>
      ) : (
        <>
          <DatabaseSection db={db} authored={authored} />
          <SeatSection db={db} mirror={mirror} selectedId={selectedId} authored={authored} />
          <PreviewSection db={db} world={world!} authored={authored} />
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

function DatabaseSection({ db, authored }: { db: CardsDatabase; authored: Authored }) {
  const [draft, setDraft] = useState<CardsDatabase>(() => structuredClone(db));
  const [section, setSection] = useState<'cards' | 'decks' | 'rules'>('cards');
  const [sel, setSel] = useState<string>('');
  const [dirty, setDirty] = useState(false);
  useEffect(() => { setDraft(structuredClone(db)); setDirty(false); }, [db]);

  const patch = (fn: (d: CardsDatabase) => void) => {
    setDraft((prev) => { const next = structuredClone(prev); fn(next); return next; });
    setDirty(true);
  };

  const list = section === 'cards' ? draft.cards : section === 'decks' ? draft.decks : [];
  const ids = list.map((e) => e.id);
  const currentId = sel && ids.includes(sel) ? sel : ids[0] ?? '';
  const card = section === 'cards' ? draft.cards.find((c) => c.id === currentId) : undefined;
  const deck = section === 'decks' ? draft.decks.find((d) => d.id === currentId) : undefined;

  const addCard = () => {
    let id = 'new-card'; let n = 1;
    while (draft.cards.some((c) => c.id === id)) { n++; id = `new-card-${n}`; }
    patch((d) => { d.cards.push({ id, name: id, kind: 'minion', cost: 1, attack: 1, health: 1, effects: [], text: '', artSeed: n }); });
    setSel(id);
  };
  const addDeck = () => {
    let id = 'new-deck'; let n = 1;
    while (draft.decks.some((d) => d.id === id)) { n++; id = `new-deck-${n}`; }
    patch((d) => { d.decks.push({ id, name: id, cards: d.cards.filter((c) => !c.token).slice(0, 1).map((c) => ({ cardId: c.id, count: 10 })) }); });
    setSel(id);
  };
  const deleteEntry = () => {
    if (!currentId) return;
    patch((d) => {
      if (section === 'cards') d.cards = d.cards.filter((c) => c.id !== currentId);
      else if (section === 'decks') d.decks = d.decks.filter((x) => x.id !== currentId);
    });
    setSel('');
  };
  const setCard = (fn: (c: CardDef) => void) => patch((d) => {
    const c = d.cards.find((x) => x.id === currentId);
    if (c) fn(c);
  });

  return (
    <div>
      <SectionTitle>{t('cards.database')}</SectionTitle>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', margin: '6px 0' }}>
        {(['cards', 'decks', 'rules'] as const).map((s) => (
          <Button key={s} variant={section === s ? 'primary' : 'default'} onClick={() => { setSection(s); setSel(''); }}>{t(`cards.section.${s}`)}</Button>
        ))}
      </div>
      {section !== 'rules' && (
        <div style={{ display: 'flex', gap: 6, margin: '6px 0' }}>
          <Select value={currentId} onChange={setSel} options={ids.map((id) => ({ value: id, label: id }))} ariaLabel={t('cards.entry')} />
          <Button onClick={section === 'cards' ? addCard : addDeck}>{section === 'cards' ? t('cards.addCard') : t('cards.addDeck')}</Button>
          <Button onClick={deleteEntry} disabled={!currentId}>{t('cards.delete')}</Button>
        </div>
      )}
      {card && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <TextInput value={card.name} onChange={(v) => setCard((c) => { c.name = v; })} ariaLabel={t('cards.name')} />
          <Select value={card.kind} onChange={(v) => setCard((c) => { c.kind = v as CardDef['kind']; })} options={[
            { value: 'minion', label: t('cards.kind.minion') },
            { value: 'spell', label: t('cards.kind.spell') },
          ]} ariaLabel={t('cards.kind')} />
          <NumField label={t('cards.cost')} value={card.cost} onChange={(v) => setCard((c) => { c.cost = v; })} />
          {card.kind === 'minion' && (
            <>
              <NumField label={t('cards.attack')} value={card.attack ?? 0} onChange={(v) => setCard((c) => { c.attack = v; })} />
              <NumField label={t('cards.health')} value={card.health ?? 0} onChange={(v) => setCard((c) => { c.health = v; })} />
              <Checkbox checked={(card.keywords ?? []).includes('taunt')} onChange={(v) => setCard((c) => {
                c.keywords = v ? [...(c.keywords ?? []), 'taunt'] : (c.keywords ?? []).filter((k) => k !== 'taunt');
              })} label="taunt" />
              <Checkbox checked={(card.keywords ?? []).includes('charge')} onChange={(v) => setCard((c) => {
                c.keywords = v ? [...(c.keywords ?? []), 'charge'] : (c.keywords ?? []).filter((k) => k !== 'charge');
              })} label="charge" />
              <Checkbox checked={card.token === true} onChange={(v) => setCard((c) => { c.token = v; })} label={t('cards.token')} />
            </>
          )}
          <TextInput value={card.text} onChange={(v) => setCard((c) => { c.text = v; })} ariaLabel={t('cards.text')} />
          <NumField label="artSeed" value={card.artSeed} onChange={(v) => setCard((c) => { c.artSeed = v; })} />
          <div style={{ fontSize: 12 }}>{t('cards.effects')}: {card.effects.length}</div>
          {card.effects.map((e, i) => (
            <div key={i} style={{ display: 'flex', gap: 4, alignItems: 'center' }}>
              <Select value={e.kind} onChange={(v) => setCard((c) => { c.effects[i]!.kind = v as typeof e.kind; })}
                options={EFFECT_KINDS.map((k) => ({ value: k, label: k }))} ariaLabel="kind" />
              <Select value={e.target} onChange={(v) => setCard((c) => { c.effects[i]!.target = v as typeof e.target; })}
                options={EFFECT_TARGETS.map((k) => ({ value: k, label: k }))} ariaLabel="target" />
              <NumberInput value={e.amount ?? 0} onChange={(v) => setCard((c) => { c.effects[i]!.amount = v; })} step={1} />
              <Button onClick={() => setCard((c) => { c.effects.splice(i, 1); })}>{t('cards.delete')}</Button>
            </div>
          ))}
          <Button onClick={() => setCard((c) => { c.effects.push({ kind: 'damage', amount: 1, target: 'chosen' }); })} disabled={card.effects.length >= 8}>
            {t('cards.addEffect')}
          </Button>
        </div>
      )}
      {deck && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <TextInput value={deck.name} onChange={(v) => patch((d) => { d.decks.find((x) => x.id === currentId)!.name = v; })} ariaLabel={t('cards.name')} />
          <div style={{ fontSize: 12 }}>{t('cards.deckTotal')}: {deck.cards.reduce((s, c) => s + c.count, 0)}</div>
          {draft.cards.filter((c) => !c.token).map((c) => {
            const entry = deck.cards.find((x) => x.cardId === c.id);
            return (
              <NumField key={c.id} label={c.id} value={entry?.count ?? 0} onChange={(v) => patch((d) => {
                const dk = d.decks.find((x) => x.id === currentId)!;
                const ex = dk.cards.find((x) => x.cardId === c.id);
                if (v <= 0) dk.cards = dk.cards.filter((x) => x.cardId !== c.id);
                else if (ex) ex.count = v;
                else dk.cards.push({ cardId: c.id, count: v });
              })} />
            );
          })}
        </div>
      )}
      {section === 'rules' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
          <NumField label="startingHealth" value={draft.rules.startingHealth} onChange={(v) => patch((d) => { d.rules.startingHealth = v; })} />
          <NumField label="startingHand" value={draft.rules.startingHand} onChange={(v) => patch((d) => { d.rules.startingHand = v; })} />
          <NumField label="maxHand" value={draft.rules.maxHand} onChange={(v) => patch((d) => { d.rules.maxHand = v; })} />
          <NumField label="resourceStart" value={draft.rules.resourceStart} onChange={(v) => patch((d) => { d.rules.resourceStart = v; })} />
          <NumField label="resourceGainPerTurn" value={draft.rules.resourceGainPerTurn} onChange={(v) => patch((d) => { d.rules.resourceGainPerTurn = v; })} />
          <NumField label="resourceMax" value={draft.rules.resourceMax} onChange={(v) => patch((d) => { d.rules.resourceMax = v; })} />
          <NumField label="drawPerTurn" value={draft.rules.drawPerTurn} onChange={(v) => patch((d) => { d.rules.drawPerTurn = v; })} />
          <NumField label="maxBoard" value={draft.rules.maxBoard} onChange={(v) => patch((d) => { d.rules.maxBoard = v; })} />
          <NumField label="fatigueDamage" value={draft.rules.fatigueDamage} onChange={(v) => patch((d) => { d.rules.fatigueDamage = v; })} />
          <NumField label="maxTurns" value={draft.rules.maxTurns} onChange={(v) => patch((d) => { d.rules.maxTurns = v; })} />
          <Select value={draft.rules.winCondition.kind} onChange={(v) => patch((d) => {
            d.rules.winCondition = v === 'score' ? { kind: 'score', target: 8 } : { kind: 'heroHealth' };
          })} options={[
            { value: 'heroHealth', label: t('cards.win.heroHealth') },
            { value: 'score', label: t('cards.win.score') },
          ]} ariaLabel={t('cards.winCondition')} />
          {draft.rules.winCondition.kind === 'score' && (
            <NumField label="scoreTarget" value={draft.rules.winCondition.target} onChange={(v) => patch((d) => {
              if (d.rules.winCondition.kind === 'score') d.rules.winCondition.target = v;
            })} />
          )}
          <Checkbox checked={draft.rules.mulligan} onChange={(v) => patch((d) => { d.rules.mulligan = v; })} label={t('cards.mulligan')} />
        </div>
      )}
      <div style={{ display: 'flex', gap: 6, marginTop: 8 }}>
        <Button variant="primary" disabled={!dirty} onClick={() => void authored('cards.setDatabase', { database: draft })}>{t('cards.saveDatabase')}</Button>
        <Button disabled={!dirty} onClick={() => { setDraft(structuredClone(db)); setDirty(false); }}>{t('cards.revert')}</Button>
      </div>
    </div>
  );
}

function SeatSection({ db, mirror, selectedId, authored }: {
  db: CardsDatabase;
  mirror: ReturnType<typeof useEditor.getState>['mirror'];
  selectedId: string | null;
  authored: Authored;
}) {
  const seats = useMemo(() => (mirror ? cardsSeatList(mirror) : []), [mirror]);
  const selected = selectedId ? mirror?.entities[selectedId] : undefined;
  const seatComp = selected?.components['CardsSeat'] as Record<string, unknown> | undefined;
  const [playerId, setPlayerId] = useState('');
  const [deckId, setDeckId] = useState('');
  const [isAi, setIsAi] = useState(false);
  const [displayName, setDisplayName] = useState('');
  useEffect(() => {
    setPlayerId(typeof seatComp?.['playerId'] === 'string' ? seatComp['playerId'] as string : '');
    setDeckId(typeof seatComp?.['deckId'] === 'string' ? seatComp['deckId'] as string : db.decks[0]?.id ?? '');
    setIsAi(seatComp?.['isAi'] === true);
    setDisplayName(typeof seatComp?.['displayName'] === 'string' ? seatComp['displayName'] as string : '');
  }, [selectedId, seatComp, db]);

  return (
    <div>
      <SectionTitle>{t('cards.seats')}</SectionTitle>
      <div style={{ fontSize: 12, display: 'flex', flexDirection: 'column', gap: 3 }}>
        {seats.map((s) => (
          <div key={s.entityId}>{s.playerId} · {s.deckId} · {s.isAi ? 'AI' : t('cards.human')} · {s.displayName}</div>
        ))}
        {seats.length === 0 && <div>{t('cards.noSeats')}</div>}
      </div>
      {selectedId && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 6, marginTop: 8 }}>
          <div style={{ fontSize: 12 }}>{t('cards.seatFor')}: {selectedId}</div>
          <TextInput value={playerId} onChange={setPlayerId} ariaLabel="playerId" />
          <Select value={deckId} onChange={setDeckId} options={db.decks.map((d) => ({ value: d.id, label: d.id }))} ariaLabel="deckId" />
          <TextInput value={displayName} onChange={setDisplayName} ariaLabel="displayName" />
          <Checkbox checked={isAi} onChange={setIsAi} label={t('cards.isAi')} />
          <Button onClick={() => void authored('component.set', {
            entityId: selectedId, componentType: 'CardsSeat',
            fields: { playerId, deckId, isAi, displayName },
          })}>{t('cards.saveSeat')}</Button>
        </div>
      )}
    </div>
  );
}

function PreviewSection({ db, world, authored }: { db: CardsDatabase; world: CardsWorldState; authored: Authored }) {
  const [viewer, setViewer] = useState<string>('spectator');
  const match = world.match;
  const projection = useMemo(() => {
    if (!match) return null;
    return viewer === 'spectator'
      ? projectForViewer(db, match, { kind: 'spectator' })
      : projectForViewer(db, match, { kind: 'player', playerId: viewer });
  }, [db, match, viewer]);
  const actions: CardsAction[] = useMemo(() => {
    if (!match || match.finished) return [];
    const pid = match.phase === 'mulligan'
      ? match.players.find((p) => !match.mulliganDone[p.playerId])?.playerId
      : match.activePlayer;
    return pid ? legalActions(db, match, pid) : [];
  }, [db, match]);

  const runAction = async (a: CardsAction) => {
    if (a.kind === 'mulligan') await authored('cards.mulligan', { playerId: a.playerId, instanceIds: a.instanceIds });
    else if (a.kind === 'play') await authored('cards.playCard', {
      playerId: a.playerId, instanceId: a.instanceId,
      ...(a.target?.instanceId ? { targetInstanceId: a.target.instanceId } : {}),
      ...(a.target?.heroId ? { targetHeroId: a.target.heroId } : {}),
    });
    else if (a.kind === 'attack') await authored('cards.attack', {
      playerId: a.playerId, attackerInstanceId: a.attackerInstanceId,
      ...(a.target.instanceId ? { targetInstanceId: a.target.instanceId } : {}),
      ...(a.target.heroId ? { targetHeroId: a.target.heroId } : {}),
    });
    else if (a.kind === 'concede') await authored('cards.concede', { playerId: a.playerId });
    else await authored('cards.endTurn', { playerId: a.playerId });
  };
  const actionLabel = (a: CardsAction): string => {
    if (a.kind === 'mulligan') return `${a.playerId}: mulligan (${a.instanceIds.length})`;
    if (a.kind === 'play') return `${a.playerId}: play ${a.instanceId}${a.target ? ` → ${a.target.instanceId ?? a.target.heroId}` : ''}`;
    if (a.kind === 'attack') return `${a.playerId}: ${a.attackerInstanceId} ⚔ ${a.target.instanceId ?? a.target.heroId}`;
    if (a.kind === 'concede') return `${a.playerId}: concede`;
    return `${a.playerId}: end turn`;
  };

  return (
    <div>
      <SectionTitle>{t('cards.preview')}</SectionTitle>
      <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap', margin: '6px 0' }}>
        <Button onClick={() => void authored('cards.startMatch', {})} disabled={!!match && !match.finished}>{t('cards.startMatch')}</Button>
        {match && !match.finished && (
          <Button onClick={() => void authored('cards.concede', { playerId: match.activePlayer })}>{t('cards.concede')}</Button>
        )}
      </div>
      {match && (
        <>
          <Select value={viewer} onChange={setViewer} options={[
            { value: 'spectator', label: t('cards.spectator') },
            ...match.players.map((p) => ({ value: p.playerId, label: p.playerId })),
          ]} ariaLabel={t('cards.viewer')} />
          {projection && (
            <div style={{ fontSize: 12, display: 'flex', flexDirection: 'column', gap: 6, marginTop: 6 }}>
              <div>{t('cards.turn')} {projection.turnNumber} · {projection.phase}{projection.finished ? ` · ${t('cards.winner')}: ${projection.winner ?? t('cards.draw')}` : ` · ${t('cards.active')}: ${projection.activePlayer}`}</div>
              {projection.players.map((p) => (
                <div key={p.playerId}>
                  <b>{p.playerId}</b> HP {p.heroHp} · {t('cards.resource')} {p.resource}/{p.resourceMax} · {t('cards.score')} {p.score} · {t('cards.deck')} {p.deckCount} · {t('cards.hand')} {p.handCount}
                  <div>{t('cards.board')}: {p.board.map((m) => `${m.name} ${m.attack}/${m.health}`).join(', ') || '—'}</div>
                  {p.hand && <div>{t('cards.hand')}: {p.hand.map((c) => `${c.name} (${c.cost})`).join(', ')}</div>}
                </div>
              ))}
              <div style={{ whiteSpace: 'pre-line', maxHeight: 140, overflow: 'auto' }}>{projection.log.slice(-15).join('\n')}</div>
            </div>
          )}
          {!match.finished && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 4, marginTop: 8 }}>
              <div style={{ fontSize: 12 }}>{t('cards.legalActions')} ({actions.length})</div>
              {actions.slice(0, 24).map((a, i) => (
                <Button key={i} onClick={() => void runAction(a)}>{actionLabel(a)}</Button>
              ))}
            </div>
          )}
        </>
      )}
    </div>
  );
}
