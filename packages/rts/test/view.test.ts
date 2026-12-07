// G8 RTS HUD view-model tests (U3): derivation from the session
// rtsView (gold/baseHp/wave progress), tower menu affordability,
// placement/range previews (core would-block verdict), and
// settlement-screen accounting at won/lost.
import { describe, expect, it } from 'vitest';
import {
  createRtsMatch, emptyScene, validateRtsMatchState,
  type RtsDatabase, type SceneData,
} from '@aether/engine-core';
import { RtsSession } from '@aether/runtime';
import {
  buildRtsHudView, previewTowerPlacement, rangeCellsFor,
  RTS_AI_ISOLATION_STATEMENT,
} from '../src/view.js';

// 12x7 open field, spawn (0,3)=36, base (11,3)=47.
const DB: RtsDatabase = {
  map: { width: 12, height: 7, blockedCells: [18], spawnCells: [36], baseCells: [47] },
  towers: [
    {
      id: 'arrow', name: 'Arrow Tower', cost: 50, range: 3, damage: 12,
      fireIntervalSteps: 6, projectileSpeed: 1.5, sellRefundRatio: 0.7,
      levels: [{ cost: 40, damage: 20, range: 3.5, fireIntervalSteps: 5 }],
    },
    {
      id: 'siege', name: 'Siege Tower', cost: 500, range: 4, damage: 80,
      fireIntervalSteps: 60, projectileSpeed: 0.8, sellRefundRatio: 0.5,
    },
  ],
  enemies: [{ id: 'grunt', hp: 36, speed: 0.06, reward: 8, baseDamage: 1 }],
  waves: [
    { id: 'w1', groups: [{ enemyId: 'grunt', count: 3, intervalSteps: 25, spawnIndex: 0 }] },
    { id: 'w2', groups: [{ enemyId: 'grunt', count: 2, intervalSteps: 20, spawnIndex: 0 }] },
  ],
  economy: { startGold: 200, waveClearBonus: 25, baseHp: 5 },
};

function buildScene(db: RtsDatabase): SceneData {
  const created = createRtsMatch(db);
  if (!created.ok) throw new Error(created.message);
  const scene = emptyScene('rts-hud-test', 'RTS HUD Test');
  scene.entities['rts-match'] = {
    id: 'rts-match', name: 'RTS Match', parentId: null, tags: [],
    components: {
      Transform: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
      RtsMatch: { database: structuredClone(db), match: created.state, enabled: true },
    },
  };
  return scene;
}

async function stepUntil(session: RtsSession, pred: () => boolean, maxSteps: number): Promise<number> {
  let steps = 0;
  while (!pred() && steps < maxSteps) {
    await session.stepOnce();
    steps++;
  }
  return steps;
}

describe('G8 rts HUD view model', () => {
  it('derives gold/baseHp/menu/wave preview from rtsView + database', () => {
    const session = new RtsSession(buildScene(DB));
    const view = session.rtsView();
    const hud = buildRtsHudView(view, DB, { match: session.match() });
    expect(hud.gold).toBe(200);
    expect(hud.baseHp).toBe(5);
    expect(hud.baseHpMax).toBe(5);
    expect(hud.phase).toBe('build');
    expect(hud.canBuild).toBe(true);
    expect(hud.canStartWave).toBe(true);
    expect(hud.settlement).toBeNull();
    expect(hud.aiIsolation).toBe(view.aiIsolation);
    expect(RTS_AI_ISOLATION_STATEMENT).toContain('core route');
    // Tower menu: costs + affordability against current gold.
    expect(hud.towerMenu).toHaveLength(2);
    const arrow = hud.towerMenu.find((t) => t.defId === 'arrow')!;
    expect(arrow).toMatchObject({ cost: 50, affordable: true, range: 3, damage: 12, maxLevel: 1 });
    expect(arrow.dps).toBeCloseTo(120);
    const siege = hud.towerMenu.find((t) => t.defId === 'siege')!;
    expect(siege).toMatchObject({ cost: 500, affordable: false, maxLevel: 0 });
    // Wave progress + next-wave composition.
    expect(hud.wave).toMatchObject({
      waveNumber: 1, totalWaves: 2, clearedWaves: 0, alive: 0,
      spawnedThisWave: 0, totalThisWave: 3, remaining: 0,
    });
    expect(hud.nextWave).toMatchObject({ waveIndex: 0, waveId: 'w1', totalEnemies: 3 });
    expect(hud.nextWave!.groups[0]).toMatchObject({ enemyId: 'grunt', count: 3, hp: 36, reward: 8 });
    // Path shading covers the spawn->base route.
    expect(hud.pathCells).toContain(36);
    expect(hud.pathCells).toContain(47);
    expect(hud.paths[0]!.cells.length).toBeGreaterThan(0);
    expect(hud.towers).toEqual([]);
    expect(hud.rangePreview).toBeNull();
  });

  it('tracks towers, upgrades, wave progress and enemies mid-wave', async () => {
    const session = new RtsSession(buildScene(DB));
    expect((await session.buildTower('arrow', 29)).ok).toBe(true); // (5,2)
    expect((await session.buildTower('arrow', 53)).ok).toBe(true); // (5,4)
    expect((await session.startWave()).ok).toBe(true);
    await stepUntil(session, () => session.match().enemies.some((e) => e.state === 'alive'), 200);
    const hud = buildRtsHudView(session.rtsView(), DB, { match: session.match() });
    expect(hud.phase).toBe('wave');
    expect(hud.canStartWave).toBe(false);
    expect(hud.canBuild).toBe(true);
    expect(hud.gold).toBe(100);
    expect(hud.towers).toHaveLength(2);
    for (const tower of hud.towers) {
      expect(tower).toMatchObject({ defId: 'arrow', level: 0, maxLevel: 1, range: 3, damage: 12 });
      expect(tower.upgradeCost).toBe(40);
      expect(tower.upgradeAffordable).toBe(true); // gold 100 >= 40
      expect(tower.sellRefund).toBe(35); // floor(50 * 0.7)
      expect(tower.rangeCells.length).toBeGreaterThan(10);
      expect(tower.rangeCells).toContain(tower.cell);
    }
    expect(hud.wave.totalThisWave).toBe(3);
    expect(hud.wave.spawnedThisWave).toBeGreaterThanOrEqual(1);
    expect(hud.wave.remaining).toBeGreaterThanOrEqual(1);
    expect(hud.wave.alive).toBeGreaterThanOrEqual(1);
    for (const enemy of hud.enemies) {
      expect(enemy.intent).toBe('advance-to-base');
      expect(enemy.hpFraction).toBeGreaterThanOrEqual(0);
      expect(enemy.hpFraction).toBeLessThanOrEqual(1);
    }
    // Next wave preview points at wave 2 during wave 1.
    expect(hud.nextWave).toMatchObject({ waveIndex: 1, waveId: 'w2', totalEnemies: 2 });
    expect(validateRtsMatchState(session.match(), DB)).toEqual([]);
  });

  it('rangeCellsFor computes the Euclidean disc the core targeting uses', () => {
    // Center (5,3)=41 on the 12-wide map.
    expect(rangeCellsFor(DB, 41, 1)).toEqual([29, 40, 41, 42, 53]);
    expect(rangeCellsFor(DB, 41, 1.5)).toEqual([28, 29, 30, 40, 41, 42, 52, 53, 54]);
    expect(rangeCellsFor(DB, 41, 0)).toEqual([41]);
    // Corner cell: disc is clipped to the map.
    expect(rangeCellsFor(DB, 0, 1)).toEqual([0, 1, 12]);
  });

  it('placement preview names refusals and detects would-block placements', async () => {
    const session = new RtsSession(buildScene(DB));
    await session.buildTower('arrow', 29);
    const match = session.match();
    const open = previewTowerPlacement(DB, match, 'arrow', 30);
    expect(open.buildable).toBe(true);
    expect(open.affordable).toBe(true);
    expect(open.wouldBlockPath).toBe(false);
    expect(open.blockedReason).toBeNull();
    expect(open.cells).toEqual(rangeCellsFor(DB, 30, 3));
    expect(previewTowerPlacement(DB, match, 'arrow', 18).blockedReason).toContain('RTS_CELL_NOT_BUILDABLE');
    expect(previewTowerPlacement(DB, match, 'arrow', 36).blockedReason).toContain('RTS_CELL_NOT_BUILDABLE');
    expect(previewTowerPlacement(DB, match, 'arrow', 47).blockedReason).toContain('RTS_CELL_NOT_BUILDABLE');
    expect(previewTowerPlacement(DB, match, 'arrow', 29).blockedReason).toContain('RTS_CELL_OCCUPIED');
    expect(previewTowerPlacement(DB, match, 'nope', 30).blockedReason).toContain('RTS_UNKNOWN_TOWER_DEF');
    expect(previewTowerPlacement(DB, match, 'arrow', 9999).blockedReason).toContain('RTS_CELL_OUT_OF_BOUNDS');
    expect(previewTowerPlacement(DB, match, 'siege', 30).affordable).toBe(false);

    // One-cell corridor: building on the only route cell blocks.
    const corridor: RtsDatabase = {
      map: {
        width: 5, height: 3,
        blockedCells: [0, 1, 2, 3, 4, 10, 11, 12, 13, 14],
        spawnCells: [5], baseCells: [9],
      },
      towers: DB.towers, enemies: DB.enemies,
      waves: [{ groups: [{ enemyId: 'grunt', count: 1, intervalSteps: 0, spawnIndex: 0 }] }],
      economy: { startGold: 200, waveClearBonus: 0, baseHp: 3 },
    };
    const corridorSession = new RtsSession(buildScene(corridor));
    const sealing = previewTowerPlacement(corridor, corridorSession.match(), 'arrow', 7);
    expect(sealing.wouldBlockPath).toBe(true);
    expect(sealing.buildable).toBe(false);
    expect(sealing.blockedReason).toContain('RTS_PATH_WOULD_BLOCK');
    // The core agrees: the same build is refused by name.
    const refused = await corridorSession.buildTower('arrow', 7);
    expect(refused.ok).toBe(false);
    expect(refused.code).toBe('RTS_PATH_WOULD_BLOCK');
  });

  it('settlement screen accounts a won match from the ledger', async () => {
    const session = new RtsSession(buildScene(DB));
    await session.buildTower('arrow', 29);
    await session.buildTower('arrow', 53);
    await session.startWave();
    await stepUntil(session, () => session.phase === 'build' && session.match().waveIndex === 1, 3000);
    await session.startWave();
    await stepUntil(session, () => session.phase === 'won', 3000);
    expect(session.phase).toBe('won');
    const hud = buildRtsHudView(session.rtsView(), DB, { match: session.match() });
    expect(hud.canBuild).toBe(false);
    expect(hud.nextWave).toBeNull();
    const s = hud.settlement!;
    expect(s.outcome).toBe('won');
    expect(s.wavesCleared).toBe(2);
    expect(s.kills).toBe(5);
    expect(s.leaks).toBe(0);
    expect(s.killRewards).toBe(5 * 8);
    expect(s.waveBonuses).toBe(2 * 25);
    expect(s.buildSpend).toBe(100);
    expect(s.upgradeSpend).toBe(0);
    expect(s.sellRefunds).toBe(0);
    expect(s.finalGold).toBe(200 - 100 + 40 + 50);
    expect(s.baseHp).toBe(5);
    expect(s.towersStanding).toBe(2);
    expect(s.stepsElapsed).toBe(session.stepCount);
  });

  it('settlement screen accounts a lost match; view-only derivation nulls core counters', async () => {
    const db = structuredClone(DB);
    db.economy.baseHp = 2;
    const session = new RtsSession(buildScene(db));
    await session.startWave();
    await stepUntil(session, () => session.phase === 'lost', 3000);
    expect(session.phase).toBe('lost');
    const view = session.rtsView();
    const hud = buildRtsHudView(view, db, { match: session.match() });
    expect(hud.settlement!.outcome).toBe('lost');
    expect(hud.settlement!.leaks).toBe(2);
    expect(hud.settlement!.baseHp).toBeLessThanOrEqual(0);
    expect(hud.settlement!.wavesCleared).toBe(0);
    // Without match state: view-derivable counts stay, ledger
    // accounting is null rather than guessed; preview still works.
    const viewOnly = buildRtsHudView(view, db, { preview: { defId: 'arrow', cell: 30 } });
    expect(viewOnly.wave.spawnedThisWave).toBeNull();
    expect(viewOnly.wave.remaining).toBeNull();
    expect(viewOnly.settlement!.killRewards).toBeNull();
    expect(viewOnly.settlement!.leaks).toBe(2);
    expect(viewOnly.rangePreview).not.toBeNull();
    expect(viewOnly.rangePreview!.cells.length).toBeGreaterThan(0);
  });

  it('does not mutate its inputs', async () => {
    const session = new RtsSession(buildScene(DB));
    await session.buildTower('arrow', 29);
    const view = session.rtsView();
    const match = session.match();
    const viewBefore = structuredClone(view);
    const matchBefore = structuredClone(match);
    buildRtsHudView(view, DB, { match, preview: { defId: 'arrow', cell: 30 } });
    expect(view).toEqual(viewBefore);
    expect(match).toEqual(matchBefore);
  });
});
