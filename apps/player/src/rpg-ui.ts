// G1 RPG player UI: HUD, quest tracker, dialogue, shop, battle,
// inventory/equipment panels. Plain DOM overlay over the 2D
// canvas; every action calls the RpgSession API (which turns it
// into an M0 command) — the UI never writes game state itself.
import type { GameRuntime } from '@aether/runtime';

type RpgState = NonNullable<ReturnType<GameRuntime['rpgState']>>;
export type TranslateFn = (key: string, vars?: Record<string, string | number>) => string;

const CSS = `
#rpg-ui { position: fixed; inset: 0; pointer-events: none; font-family: system-ui, sans-serif; color: #f2f2f2; z-index: 40; }
#rpg-ui .card { background: rgba(12,12,14,.88); border: 1px solid #3a3a40; border-radius: 10px; padding: 10px 12px; pointer-events: auto; }
#rpg-hud { position: absolute; top: 12px; left: 12px; min-width: 230px; }
#rpg-hud .name { font-size: 15px; font-weight: 600; }
#rpg-hud .bar { height: 10px; background: #2a2a2e; border-radius: 5px; overflow: hidden; margin: 4px 0; }
#rpg-hud .fill { height: 100%; }
#rpg-hud .hp { background: #e8e8e8; } #rpg-hud .mp { background: #8a8a92; } #rpg-hud .xp { background: #c9c9cf; height: 100%; }
#rpg-hud .row { display: flex; justify-content: space-between; font-size: 12px; color: #c9c9cf; }
#rpg-quests { position: absolute; top: 12px; right: 12px; min-width: 210px; max-width: 300px; }
#rpg-quests .q { font-size: 13px; margin: 4px 0; }
#rpg-quests .obj { font-size: 12px; color: #b9b9c0; margin-left: 10px; }
#rpg-dialogue { position: absolute; left: 50%; transform: translateX(-50%); bottom: 18px; width: min(680px, 92vw); }
#rpg-dialogue .speaker { font-weight: 600; margin-bottom: 4px; }
#rpg-dialogue .text { font-size: 15px; line-height: 1.5; min-height: 44px; }
#rpg-ui button { background: #1c1c20; color: #f2f2f2; border: 1px solid #4a4a52; border-radius: 7px; padding: 6px 12px; margin: 3px 3px 0 0; cursor: pointer; font-size: 13px; }
#rpg-ui button:hover:not(:disabled) { background: #2c2c32; }
#rpg-ui button:disabled { opacity: .45; cursor: default; }
#rpg-shop, #rpg-battle, #rpg-inventory { position: absolute; left: 50%; top: 50%; transform: translate(-50%,-50%); width: min(640px, 94vw); max-height: 86vh; overflow: auto; }
#rpg-ui table { width: 100%; border-collapse: collapse; font-size: 13px; }
#rpg-ui td, #rpg-ui th { padding: 4px 6px; border-bottom: 1px solid #2c2c32; text-align: left; }
#rpg-battle .combatants { display: flex; gap: 8px; flex-wrap: wrap; }
#rpg-battle .combatant { border: 1px solid #3a3a40; border-radius: 8px; padding: 8px; min-width: 130px; }
#rpg-battle .combatant.current { border-color: #f2f2f2; }
#rpg-battle .combatant.dead { opacity: .4; }
#rpg-battle .combatant.targetable { cursor: pointer; }
#rpg-battle .combatant.targetable:hover { border-color: #f2f2f2; }
#rpg-battle .log { font-size: 12px; color: #c9c9cf; max-height: 110px; overflow: auto; margin-top: 8px; white-space: pre-line; }
#rpg-victory { position: absolute; left: 50%; top: 22%; transform: translateX(-50%); font-size: 26px; font-weight: 700; text-align: center; }
#rpg-error { position: absolute; left: 50%; transform: translateX(-50%); bottom: 120px; color: #ffb3b3; font-size: 13px; }
#rpg-ui .hint { font-size: 11px; color: #9a9aa2; margin-top: 6px; }
`;

export interface RpgUi {
  update(state: RpgState): void;
  dispose(): void;
}

export function mountRpgUi(runtime: GameRuntime, t: TranslateFn): RpgUi {
  const style = document.createElement('style');
  style.textContent = CSS;
  document.head.appendChild(style);
  const root = document.createElement('div');
  root.id = 'rpg-ui';
  root.innerHTML = `
    <div id="rpg-hud" class="card"></div>
    <div id="rpg-quests" class="card"></div>
    <div id="rpg-dialogue" class="card" style="display:none"></div>
    <div id="rpg-shop" class="card" style="display:none"></div>
    <div id="rpg-battle" class="card" style="display:none"></div>
    <div id="rpg-inventory" class="card" style="display:none"></div>
    <div id="rpg-victory" class="card" style="display:none"></div>
    <div id="rpg-error"></div>`;
  document.body.appendChild(root);
  const $ = (id: string) => root.querySelector<HTMLElement>(`#${id}`)!;

  let showInventory = false;
  let battleSub: 'root' | 'skill' | 'item' | 'target' = 'root';
  let pendingSkill: string | null = null;
  let errorText = '';
  let lastSig = '';

  const session = () => runtime.rpg!;
  const run = (p: Promise<string | null>) => {
    void p.then((err) => { errorText = err ?? ''; lastSig = ''; }).catch((e) => { errorText = String(e); lastSig = ''; });
  };

  const onKey = (e: KeyboardEvent) => {
    if (!runtime.rpg) return;
    if (e.code === 'KeyI') { showInventory = !showInventory; lastSig = ''; }
    if (e.code === 'Escape') { showInventory = false; lastSig = ''; }
  };
  window.addEventListener('keydown', onKey);

  function bar(cls: string, cur: number, max: number): string {
    const pct = max > 0 ? Math.max(0, Math.min(100, (cur / max) * 100)) : 0;
    return `<div class="bar"><div class="fill ${cls}" style="width:${pct}%"></div></div>`;
  }

  function renderHud(s: RpgState): void {
    const h = s.hud;
    $('rpg-hud').innerHTML = `
      <div class="name">${t('rpg.hero')} · ${t('rpg.level', { level: h.level })}</div>
      ${bar('hp', h.hp, h.maxHp)}
      <div class="row"><span>${t('rpg.hp')} ${h.hp}/${h.maxHp}</span><span>${t('rpg.mp')} ${h.mp}/${h.maxMp}</span></div>
      ${bar('mp', h.mp, h.maxMp)}
      ${bar('xp', h.xp, h.xpNeed)}
      <div class="row"><span>${t('rpg.xp')} ${h.xp}/${h.xpNeed}</span><span>${t('rpg.gold')} ${h.gold}</span></div>
      <div class="row"><span>ATK ${h.stats.atk} DEF ${h.stats.def} MAG ${h.stats.mag} SPD ${h.stats.spd}</span>${h.skillPoints > 0 ? `<span>${t('rpg.skillPoints', { n: h.skillPoints })}</span>` : ''}</div>
      <div class="hint">${t('rpg.hint')}</div>`;
  }

  function renderQuests(s: RpgState): void {
    const active = s.quests.filter((q) => q.status !== 'turnedIn');
    $('rpg-quests').innerHTML = `<div style="font-weight:600">${t('rpg.quests')}</div>` + (active.length === 0
      ? `<div class="q">${t('rpg.noQuests')}</div>`
      : active.map((q) => `<div class="q">${q.title} <span style="color:#9a9aa2">[${t(`rpg.questStatus.${q.status}`)}]</span>${q.objectives.map((o) => `<div class="obj">${o.done ? '✓' : '·'} ${o.kind} ${o.targetId} ${o.current}/${o.needed}</div>`).join('')}</div>`).join(''));
  }

  function renderDialogue(s: RpgState): void {
    const el = $('rpg-dialogue');
    if (!s.dialogue) { el.style.display = 'none'; return; }
    el.style.display = 'block';
    const d = s.dialogue;
    el.innerHTML = `<div class="speaker">${d.speaker}</div><div class="text">${d.text}</div><div id="rpg-choices"></div>`;
    const box = el.querySelector('#rpg-choices')!;
    if (d.choices.length > 0) {
      for (const c of d.choices) {
        const b = document.createElement('button');
        b.textContent = c.text;
        b.onclick = () => run(session().chooseDialogue(c.index));
        box.appendChild(b);
      }
    } else {
      const b = document.createElement('button');
      b.textContent = d.ended ? t('rpg.close') : t('rpg.continue');
      b.onclick = () => run(session().advanceDialogue());
      box.appendChild(b);
    }
  }

  function renderShop(s: RpgState): void {
    const el = $('rpg-shop');
    if (!s.shop) { el.style.display = 'none'; return; }
    el.style.display = 'block';
    const shop = s.shop;
    const sellable = s.inventory.items.filter((i) => i.sellable);
    el.innerHTML = `<div style="font-weight:600;font-size:16px">${shop.name}</div>
      <div class="row" style="display:flex;justify-content:space-between"><span>${t('rpg.gold')} ${shop.gold}</span><span>${t('rpg.sellRate', { pct: shop.sellRatePct })}</span></div>
      <table>${shop.entries.map((e) => `<tr><td>${e.name}</td><td>${e.price}g</td><td>${e.stock === null ? '∞' : e.stock}</td><td><button data-buy="${e.itemId}" ${e.affordable && e.stock !== 0 ? '' : 'disabled'}>${t('rpg.buy')}</button></td></tr>`).join('')}</table>
      <div style="font-weight:600;margin-top:10px">${t('rpg.sell')}</div>
      <table>${sellable.map((i) => `<tr><td>${i.name} ×${i.count}</td><td>${Math.floor(i.price * shop.sellRatePct / 100)}g</td><td><button data-sell="${i.instanceId}">${t('rpg.sell')}</button></td></tr>`).join('') || `<tr><td>${t('rpg.nothingToSell')}</td></tr>`}</table>
      <button data-close="1">${t('rpg.close')}</button>`;
    el.querySelectorAll<HTMLButtonElement>('[data-buy]').forEach((b) => { b.onclick = () => run(session().buy(b.dataset['buy']!, 1)); });
    el.querySelectorAll<HTMLButtonElement>('[data-sell]').forEach((b) => { b.onclick = () => run(session().sell(b.dataset['sell']!, 1)); });
    el.querySelector<HTMLButtonElement>('[data-close]')!.onclick = () => { session().closeShop(); lastSig = ''; };
  }

  function renderBattle(s: RpgState): void {
    const el = $('rpg-battle');
    if (!s.battle) { el.style.display = 'none'; battleSub = 'root'; pendingSkill = null; return; }
    el.style.display = 'block';
    const b = s.battle;
    const playerTurn = b.phase === 'active' && b.combatants.some((c) => c.isCurrent && c.side === 'party');
    const targeting = battleSub === 'target';
    const card = (c: (typeof b.combatants)[number]) => `
      <div class="combatant ${c.isCurrent ? 'current' : ''} ${c.alive ? '' : 'dead'} ${targeting && c.alive && c.side === 'enemy' ? 'targetable' : ''}" data-cid="${c.cid}">
        <div style="font-weight:600">${c.name}</div>
        ${bar('hp', c.hp, c.maxHp)}
        <div style="font-size:12px">${c.hp}/${c.maxHp}${c.side === 'party' ? ` · MP ${c.mp}/${c.maxMp}` : ''}</div>
        ${c.statusEffects.map((se) => `<div style="font-size:11px;color:#c9c9cf">${se.kind} (${se.turnsLeft})</div>`).join('')}
      </div>`;
    let actions = '';
    if (b.phase !== 'active') {
      actions = `<div style="font-size:16px;font-weight:600">${t(`rpg.battle.${b.phase}`)}</div><button data-act="settle">${t('rpg.settle')}</button>`;
    } else if (!playerTurn) {
      actions = `<div>${t('rpg.enemyTurn')}</div>`;
    } else if (battleSub === 'root') {
      actions = `
        <button data-act="attack">${t('rpg.attack')}</button>
        <button data-act="skill">${t('rpg.skills')}</button>
        <button data-act="item">${t('rpg.items')}</button>
        <button data-act="defend">${t('rpg.defend')}</button>
        <button data-act="flee">${t('rpg.flee')}</button>`;
    } else if (battleSub === 'skill') {
      const db = runtime.renderScene?.settings['rpg'] as { database?: { skills: { id: string; name: string; mpCost: number; target: string }[] } } | undefined;
      const actor = runtime.renderScene?.entities[s.hud ? Object.keys(runtime.renderScene.entities).find((id) => runtime.renderScene!.entities[id]!.components['RpgActor'])! : '']?.components['RpgActor'] as { learnedSkills?: string[] } | undefined;
      const known = actor?.learnedSkills ?? [];
      actions = known.map((sid) => {
        const sk = db?.database?.skills.find((x) => x.id === sid);
        return `<button data-skill="${sid}" ${sk && s.hud.mp >= sk.mpCost ? '' : 'disabled'}>${sk?.name ?? sid} (${sk?.mpCost ?? '?'} MP)</button>`;
      }).join('') + `<button data-act="back">${t('rpg.back')}</button>`;
    } else if (battleSub === 'item') {
      const usable = s.inventory.items.filter((i) => i.kind === 'consumable');
      actions = usable.map((i) => `<button data-item="${i.instanceId}">${i.name} ×${i.count}</button>`).join('') + `<button data-act="back">${t('rpg.back')}</button>`;
    } else {
      actions = `<div>${t('rpg.chooseTarget')}</div><button data-act="back">${t('rpg.back')}</button>`;
    }
    el.innerHTML = `<div style="font-weight:600;font-size:16px">${t('rpg.battleTitle')} · ${t('rpg.round', { n: b.round })}</div>
      <div class="combatants">${b.combatants.map(card).join('')}</div>
      <div style="margin-top:8px">${actions}</div>
      <div class="log">${b.log.slice(-8).join('\n')}</div>`;
    el.querySelectorAll<HTMLButtonElement>('[data-act]').forEach((btn) => {
      btn.onclick = () => {
        const act = btn.dataset['act']!;
        if (act === 'attack') { pendingSkill = null; battleSub = 'target'; lastSig = ''; }
        else if (act === 'skill') { battleSub = 'skill'; lastSig = ''; }
        else if (act === 'item') { battleSub = 'item'; lastSig = ''; }
        else if (act === 'back') { battleSub = 'root'; pendingSkill = null; lastSig = ''; }
        else if (act === 'settle') { run(session().battleSettle()); }
        else if (act === 'defend') { battleSub = 'root'; run(session().battleAction({ kind: 'defend', actorCid: b.currentCid! })); }
        else if (act === 'flee') { battleSub = 'root'; run(session().battleAction({ kind: 'flee', actorCid: b.currentCid! })); }
      };
    });
    el.querySelectorAll<HTMLButtonElement>('[data-skill]').forEach((btn) => {
      btn.onclick = () => {
        const sid = btn.dataset['skill']!;
        const db = runtime.renderScene?.settings['rpg'] as { database?: { skills: { id: string; target: string }[] } } | undefined;
        const target = db?.database?.skills.find((x) => x.id === sid)?.target ?? 'enemy';
        if (target === 'self') { battleSub = 'root'; run(session().battleAction({ kind: 'skill', actorCid: b.currentCid!, skillId: sid })); }
        else if (target === 'ally') {
          const self = b.combatants.find((c) => c.isCurrent);
          battleSub = 'root';
          run(session().battleAction({ kind: 'skill', actorCid: b.currentCid!, skillId: sid, ...(self ? { targetCid: self.cid } : {}) }));
        } else { pendingSkill = sid; battleSub = 'target'; lastSig = ''; }
      };
    });
    el.querySelectorAll<HTMLButtonElement>('[data-item]').forEach((btn) => {
      btn.onclick = () => { battleSub = 'root'; run(session().battleAction({ kind: 'item', actorCid: b.currentCid!, instanceId: btn.dataset['item']!, targetCid: b.currentCid! })); };
    });
    if (targeting) {
      el.querySelectorAll<HTMLElement>('[data-cid]').forEach((cardEl) => {
        cardEl.onclick = () => {
          const cid = cardEl.dataset['cid']!;
          const c = b.combatants.find((x) => x.cid === cid);
          if (!c || !c.alive || c.side !== 'enemy') return;
          const skill = pendingSkill;
          battleSub = 'root'; pendingSkill = null;
          run(session().battleAction(skill ? { kind: 'skill', actorCid: b.currentCid!, skillId: skill, targetCid: cid } : { kind: 'attack', actorCid: b.currentCid!, targetCid: cid }));
        };
      });
    }
  }

  function renderInventory(s: RpgState): void {
    const el = $('rpg-inventory');
    if (!showInventory) { el.style.display = 'none'; return; }
    el.style.display = 'block';
    const inv = s.inventory;
    const eq = inv.equipment;
    const db = runtime.renderScene?.settings['rpg'] as { database?: { skills: { id: string; name: string; mpCost: number }[] } } | undefined;
    const actor = runtime.renderScene?.entities[Object.keys(runtime.renderScene.entities).find((id) => runtime.renderScene!.entities[id]!.components['RpgActor'])!]?.components['RpgActor'] as { learnedSkills?: string[] } | undefined;
    const known = new Set(actor?.learnedSkills ?? []);
    const learnable = (db?.database?.skills ?? []).filter((sk) => !known.has(sk.id));
    el.innerHTML = `<div style="font-weight:600;font-size:16px">${t('rpg.inventory')} (${inv.usedSlots}/${inv.capacity})</div>
      <table>${inv.items.map((i) => `<tr><td>${i.name} ×${i.count}</td><td>${i.kind}</td><td>
        ${i.kind === 'consumable' ? `<button data-use="${i.instanceId}">${t('rpg.use')}</button>` : ''}
        ${i.kind === 'equipment' ? `<button data-equip="${i.instanceId}">${t('rpg.equip')}</button>` : ''}
        <button data-drop="${i.instanceId}">${t('rpg.drop')}</button></td></tr>`).join('') || `<tr><td>${t('rpg.empty')}</td></tr>`}</table>
      <div style="font-weight:600;margin-top:10px">${t('rpg.equipment')}</div>
      <table>${(['weapon', 'armor', 'accessory'] as const).map((slot) => `<tr><td>${t(`rpg.slot.${slot}`)}</td><td>${eq[slot]?.name ?? '—'}</td><td>${eq[slot] ? `<button data-unequip="${slot}">${t('rpg.unequip')}</button>` : ''}</td></tr>`).join('')}</table>
      ${s.hud.skillPoints > 0 && learnable.length > 0 ? `<div style="font-weight:600;margin-top:10px">${t('rpg.learnSkill', { n: s.hud.skillPoints })}</div>${learnable.map((sk) => `<button data-learn="${sk.id}">${sk.name} (${sk.mpCost} MP)</button>`).join('')}` : ''}
      <button data-close="1">${t('rpg.close')}</button>`;
    el.querySelectorAll<HTMLButtonElement>('[data-use]').forEach((b) => { b.onclick = () => run(session().useItem(b.dataset['use']!)); });
    el.querySelectorAll<HTMLButtonElement>('[data-equip]').forEach((b) => { b.onclick = () => run(session().equip(b.dataset['equip']!)); });
    el.querySelectorAll<HTMLButtonElement>('[data-unequip]').forEach((b) => { b.onclick = () => run(session().unequip(b.dataset['unequip']!)); });
    el.querySelectorAll<HTMLButtonElement>('[data-drop]').forEach((b) => { b.onclick = () => run(session().dropItem(b.dataset['drop']!, 1)); });
    el.querySelectorAll<HTMLButtonElement>('[data-learn]').forEach((b) => { b.onclick = () => run(session().learnSkill(b.dataset['learn']!)); });
    el.querySelector<HTMLButtonElement>('[data-close]')!.onclick = () => { showInventory = false; lastSig = ''; };
  }

  return {
    update(s: RpgState): void {
      const sig = [s.revision, s.mode, s.dialogue?.nodeId ?? '', s.battle ? `${s.battle.round}:${s.battle.currentCid}:${s.battle.phase}:${s.battle.log.length}` : '', showInventory, battleSub, errorText, s.hud.hp, s.hud.mp, s.flags['game-complete'] ? 1 : 0].join('|');
      if (sig === lastSig) return;
      lastSig = sig;
      renderHud(s);
      renderQuests(s);
      renderDialogue(s);
      renderShop(s);
      renderBattle(s);
      renderInventory(s);
      const v = $('rpg-victory');
      if (s.flags['game-complete']) { v.style.display = 'block'; v.textContent = t('rpg.victory'); }
      else v.style.display = 'none';
      $('rpg-error').textContent = errorText;
    },
    dispose(): void {
      window.removeEventListener('keydown', onKey);
      root.remove();
      style.remove();
    },
  };
}
