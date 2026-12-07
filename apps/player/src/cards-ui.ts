// G4 cards player UI: opponent panel + board, own board, hand,
// hero panels, public log, mulligan, target selection, winner
// banner. Plain DOM overlay; renders exclusively from the human
// seat's projection view (CardsMatchView) so hidden information
// cannot be displayed. Every action calls the CardsSession API
// (M0 commands) — the UI never writes game state itself.
import type { GameRuntime } from '@aether/runtime';
import type { CardsMatchView } from '@aether/cards';
import type { TranslateFn } from './rpg-ui.js';

type CardsState = NonNullable<ReturnType<GameRuntime['cardsState']>>;

const CSS = `
#cards-ui { position: fixed; inset: 0; pointer-events: none; font-family: system-ui, sans-serif; color: #f2f2f2; z-index: 40; }
#cards-ui .panel { background: rgba(12,12,14,.9); border: 1px solid #3a3a40; border-radius: 10px; padding: 8px 12px; pointer-events: auto; }
#cards-opp { position: absolute; top: 10px; left: 50%; transform: translateX(-50%); display: flex; gap: 14px; align-items: center; }
#cards-opp-board { position: absolute; top: 76px; left: 50%; transform: translateX(-50%); display: flex; gap: 8px; }
#cards-own-board { position: absolute; bottom: 196px; left: 50%; transform: translateX(-50%); display: flex; gap: 8px; }
#cards-bottom { position: absolute; bottom: 10px; left: 50%; transform: translateX(-50%); display: flex; gap: 12px; align-items: flex-end; }
#cards-hand { display: flex; gap: 6px; }
#cards-log { position: absolute; right: 10px; top: 150px; width: 250px; max-height: 260px; overflow: auto; font-size: 11px; color: #c9c9cf; white-space: pre-line; }
#cards-ui .hero { text-align: center; min-width: 120px; }
#cards-ui .hero .name { font-weight: 600; font-size: 14px; }
#cards-ui .hero .stats { font-size: 12px; color: #c9c9cf; }
#cards-ui .hero.targetable { border-color: #f2f2f2; cursor: pointer; }
#cards-ui .hero.active { border-color: #f2f2f2; }
#cards-ui .minion { width: 84px; border: 1px solid #3a3a40; border-radius: 8px; padding: 5px; background: rgba(18,18,22,.94); text-align: center; pointer-events: auto; }
#cards-ui .minion img { width: 72px; height: 54px; object-fit: cover; border-radius: 4px; }
#cards-ui .minion .nm { font-size: 11px; font-weight: 600; }
#cards-ui .minion .st { font-size: 12px; }
#cards-ui .minion .kw { font-size: 10px; color: #9a9aa2; }
#cards-ui .minion.can-attack { border-color: #f2f2f2; cursor: pointer; }
#cards-ui .minion.selected { outline: 2px solid #f2f2f2; }
#cards-ui .minion.targetable { border-color: #ff8a8a; cursor: pointer; }
#cards-ui .minion.exhausted { opacity: .55; }
#cards-ui .card { width: 104px; border: 1px solid #3a3a40; border-radius: 8px; padding: 5px; background: rgba(18,18,22,.96); pointer-events: auto; }
#cards-ui .card img { width: 92px; height: 69px; object-fit: cover; border-radius: 4px; }
#cards-ui .card .nm { font-size: 11px; font-weight: 600; }
#cards-ui .card .tx { font-size: 10px; color: #b9b9c0; min-height: 24px; }
#cards-ui .card .st { font-size: 12px; display: flex; justify-content: space-between; }
#cards-ui .card.playable { border-color: #f2f2f2; cursor: pointer; }
#cards-ui .card.selected { outline: 2px solid #f2f2f2; }
#cards-ui .card.marked { outline: 2px solid #ff8a8a; opacity: .75; }
#cards-ui .card.unplayable { opacity: .5; }
#cards-ui .backs { display: flex; gap: 3px; }
#cards-ui .back { width: 22px; height: 32px; border: 1px solid #4a4a52; border-radius: 3px; background: #232329; }
#cards-ui button { background: #1c1c20; color: #f2f2f2; border: 1px solid #4a4a52; border-radius: 7px; padding: 7px 14px; cursor: pointer; font-size: 13px; pointer-events: auto; }
#cards-ui button:hover:not(:disabled) { background: #2c2c32; }
#cards-ui button:disabled { opacity: .45; cursor: default; }
#cards-actions { display: flex; flex-direction: column; gap: 6px; }
#cards-banner { position: absolute; left: 50%; top: 30%; transform: translate(-50%,-50%); text-align: center; font-size: 26px; font-weight: 700; }
#cards-error { position: absolute; left: 50%; transform: translateX(-50%); bottom: 186px; color: #ffb3b3; font-size: 13px; }
#cards-hint { position: absolute; left: 50%; transform: translateX(-50%); bottom: 164px; font-size: 12px; color: #c9c9cf; }
`;

export interface CardsUi {
  update(state: CardsState): void;
  dispose(): void;
}

export function mountCardsUi(runtime: GameRuntime, t: TranslateFn): CardsUi {
  const style = document.createElement('style');
  style.textContent = CSS;
  document.head.appendChild(style);
  const root = document.createElement('div');
  root.id = 'cards-ui';
  root.innerHTML = `
    <div id="cards-opp"></div>
    <div id="cards-opp-board"></div>
    <div id="cards-own-board"></div>
    <div id="cards-log" class="panel"></div>
    <div id="cards-banner" class="panel" style="display:none"></div>
    <div id="cards-hint"></div>
    <div id="cards-error"></div>
    <div id="cards-bottom">
      <div id="cards-hero" class="panel hero"></div>
      <div id="cards-hand"></div>
      <div id="cards-actions"></div>
    </div>`;
  document.body.appendChild(root);
  const $ = (id: string) => root.querySelector<HTMLElement>(`#${id}`)!;

  let selectedCard: string | null = null;
  let selectedAttacker: string | null = null;
  let mulliganMarks = new Set<string>();
  let errorText = '';
  let lastSig = '';
  let lastView: CardsMatchView | null = null;

  const session = () => runtime.cards!;
  const run = (p: Promise<string | null>) => {
    void p.then((err) => { errorText = err ?? ''; lastSig = ''; }).catch((e) => { errorText = String(e); lastSig = ''; });
  };
  const seatName = (state: CardsState, playerId: string) =>
    state.seats.find((s) => s.playerId === playerId)?.displayName ?? playerId;

  function heroHtml(state: CardsState, v: CardsMatchView, who: 'self' | 'opponent', targetable: boolean): string {
    const p = who === 'self' ? v.self : v.opponent;
    const cls = ['panel', 'hero', p.isActive ? 'active' : '', targetable ? 'targetable' : ''].join(' ');
    const scorePart = v.winLabel.includes('score') ? ` · ${t('cards.score')} ${p.score}` : '';
    return `<div class="${cls}" data-hero="${p.playerId}">
      <div class="name">${seatName(state, p.playerId)}${p.isActive ? ' ●' : ''}</div>
      <div class="stats">HP ${p.heroHp}/${p.maxHeroHp} · ${t('cards.resource')} ${p.resource}/${p.resourceMax}${scorePart}</div>
      <div class="stats">${t('cards.deck')} ${p.deckCount} · ${t('cards.hand')} ${p.handCount} · ${t('cards.discard')} ${p.discardCount}</div>
    </div>`;
  }

  function minionHtml(m: CardsMatchView['self']['board'][number], cls: string): string {
    const kw = m.keywords.length > 0 ? `<div class="kw">${m.keywords.join(' · ')}</div>` : '';
    return `<div class="minion ${cls}" data-minion="${m.instanceId}">
      <img src="assets/card-${m.defId}.png" alt="" onerror="this.style.display='none'">
      <div class="nm">${m.name}</div>${kw}
      <div class="st">ATK ${m.attack} · HP ${m.health}</div>
    </div>`;
  }

  function update(state: CardsState): void {
    const v = state.view;
    lastView = v;
    const sig = JSON.stringify([state.matchHash, state.revision, selectedCard, selectedAttacker, [...mulliganMarks], errorText]);
    if (sig === lastSig) return;
    lastSig = sig;
    $('cards-error').textContent = errorText;
    if (!v) {
      $('cards-opp').innerHTML = '';
      $('cards-opp-board').innerHTML = '';
      $('cards-own-board').innerHTML = '';
      $('cards-hand').innerHTML = '';
      $('cards-hero').innerHTML = '';
      $('cards-actions').innerHTML = '';
      $('cards-banner').style.display = 'none';
      return;
    }
    const myTurn = v.activePlayer === state.humanPlayerId && !v.finished && v.phase === 'main';
    const selCard = v.hand.find((c) => c.instanceId === selectedCard);
    const selAttacker = v.attackers.find((a) => a.instanceId === selectedAttacker);
    const targetMinions = new Set<string>([
      ...(selCard?.targetInstanceIds ?? []),
      ...(selAttacker?.targetInstanceIds ?? []),
    ]);
    const targetHeroes = new Set<string>([
      ...(selCard?.targetHeroIds ?? []),
      ...(selAttacker?.canAttackHero ? [v.opponent.playerId] : []),
    ]);

    // Opponent panel + hand backs (count only — no identities).
    const backs = Array.from({ length: v.opponent.handCount }, () => '<div class="back"></div>').join('');
    $('cards-opp').innerHTML = `${heroHtml(state, v, 'opponent', targetHeroes.has(v.opponent.playerId))}<div class="backs">${backs}</div>`;
    $('cards-opp-board').innerHTML = v.opponent.board.map((m) =>
      minionHtml(m, targetMinions.has(m.instanceId) ? 'targetable' : '')).join('');
    $('cards-own-board').innerHTML = v.self.board.map((m) => {
      const cls = [
        m.canAttack ? 'can-attack' : '',
        m.exhausted ? 'exhausted' : '',
        selectedAttacker === m.instanceId ? 'selected' : '',
        targetMinions.has(m.instanceId) ? 'targetable' : '',
      ].join(' ');
      return minionHtml(m, cls);
    }).join('');
    $('cards-hero').outerHTML = heroHtml(state, v, 'self', targetHeroes.has(v.self.playerId)).replace('class="panel hero', 'id="cards-hero" class="panel hero');
    $('cards-hand').innerHTML = v.hand.map((c) => {
      const cls = ['card',
        c.playable && myTurn ? 'playable' : 'unplayable',
        selectedCard === c.instanceId ? 'selected' : '',
        mulliganMarks.has(c.instanceId) ? 'marked' : '',
      ].join(' ');
      const st = c.kind === 'minion' ? `<span>ATK ${c.attack} · HP ${c.health}</span>` : '<span>SPELL</span>';
      return `<div class="${cls}" data-card="${c.instanceId}">
        <img src="assets/card-${c.defId}.png" alt="" onerror="this.style.display='none'">
        <div class="nm">${c.name}</div>
        <div class="tx">${c.text}</div>
        <div class="st"><span>◆ ${c.cost}</span>${st}</div>
      </div>`;
    }).join('');
    $('cards-log').textContent = v.log.slice(-30).join('\n');
    $('cards-log').scrollTop = $('cards-log').scrollHeight;

    const actions: string[] = [];
    if (v.phase === 'mulligan' && !v.finished) {
      actions.push(`<button id="cards-mulligan-confirm">${t('cards.mulliganConfirm')}</button>`);
      $('cards-hint').textContent = t('cards.mulliganHint');
    } else if (myTurn) {
      actions.push(`<button id="cards-end-turn">${t('cards.endTurn')}</button>`);
      $('cards-hint').textContent = selCard || selAttacker ? t('cards.chooseTarget') : t('cards.yourTurn');
    } else if (!v.finished) {
      $('cards-hint').textContent = t('cards.opponentTurn');
    } else {
      $('cards-hint').textContent = '';
    }
    if (!v.finished) actions.push(`<button id="cards-concede">${t('cards.concede')}</button>`);
    if (v.finished) actions.push(`<button id="cards-rematch">${t('cards.newMatch')}</button>`);
    $('cards-actions').innerHTML = actions.join('');

    const banner = $('cards-banner');
    if (v.finished) {
      banner.style.display = 'block';
      banner.textContent = v.winner === state.humanPlayerId
        ? t('cards.victory')
        : v.winner === null ? t('cards.draw') : t('cards.defeat');
    } else {
      banner.style.display = 'none';
    }
    bind(state, v, myTurn);
  }

  function bind(state: CardsState, v: CardsMatchView, myTurn: boolean): void {
    const pickTarget = (target: { instanceId?: string; heroId?: string }) => {
      if (selectedCard) {
        const id = selectedCard;
        selectedCard = null;
        run(session().playCard(id, target));
      } else if (selectedAttacker) {
        const id = selectedAttacker;
        selectedAttacker = null;
        run(session().attack(id, target));
      }
      lastSig = '';
    };
    root.querySelectorAll<HTMLElement>('[data-card]').forEach((el) => {
      el.onclick = () => {
        const id = el.dataset['card']!;
        if (v.phase === 'mulligan') {
          if (mulliganMarks.has(id)) mulliganMarks.delete(id); else mulliganMarks.add(id);
          lastSig = '';
          return;
        }
        if (!myTurn) return;
        const card = v.hand.find((c) => c.instanceId === id);
        if (!card?.playable) return;
        selectedAttacker = null;
        if (card.needsTarget) {
          selectedCard = selectedCard === id ? null : id;
          lastSig = '';
        } else {
          selectedCard = null;
          run(session().playCard(id));
        }
      };
    });
    root.querySelectorAll<HTMLElement>('[data-minion]').forEach((el) => {
      el.onclick = () => {
        const id = el.dataset['minion']!;
        const selCard = v.hand.find((c) => c.instanceId === selectedCard);
        const selAtk = v.attackers.find((a) => a.instanceId === selectedAttacker);
        if (selCard?.targetInstanceIds.includes(id) || selAtk?.targetInstanceIds.includes(id)) {
          pickTarget({ instanceId: id });
          return;
        }
        if (myTurn && v.attackers.some((a) => a.instanceId === id)) {
          selectedCard = null;
          selectedAttacker = selectedAttacker === id ? null : id;
          lastSig = '';
        }
      };
    });
    root.querySelectorAll<HTMLElement>('[data-hero]').forEach((el) => {
      el.onclick = () => {
        const id = el.dataset['hero']!;
        const selCard = v.hand.find((c) => c.instanceId === selectedCard);
        const selAtk = v.attackers.find((a) => a.instanceId === selectedAttacker);
        if (selCard?.targetHeroIds.includes(id) || (selAtk?.canAttackHero && id === v.opponent.playerId)) {
          pickTarget({ heroId: id });
        }
      };
    });
    const endTurn = root.querySelector<HTMLButtonElement>('#cards-end-turn');
    if (endTurn) endTurn.onclick = () => { selectedCard = null; selectedAttacker = null; run(session().endTurn()); };
    const concede = root.querySelector<HTMLButtonElement>('#cards-concede');
    if (concede) concede.onclick = () => run(session().concede());
    const rematch = root.querySelector<HTMLButtonElement>('#cards-rematch');
    if (rematch) rematch.onclick = () => { mulliganMarks.clear(); run(session().startMatch()); };
    const mulligan = root.querySelector<HTMLButtonElement>('#cards-mulligan-confirm');
    if (mulligan) mulligan.onclick = () => {
      const ids = [...mulliganMarks];
      mulliganMarks.clear();
      run(session().mulligan(ids));
    };
  }

  return {
    update,
    dispose(): void {
      root.remove();
      style.remove();
    },
  };
}
