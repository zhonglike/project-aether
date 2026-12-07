// G8 RTS autoBot + dual-sample tests (U3): plan validation,
// deterministic build-phase deferral and wave-phase threshold
// builds on a synthetic dataset, full autoBot completions of
// Ember Defense and Frost Line through the real RtsSession
// (won, base intact, ledger conserved, waveCleared per wave),
// and sample-scene validation (deep validation, routes, plan
// legality, zero shared ids, alternate corridor).
import { describe, expect, it } from 'vitest';
import {
  createRtsMatch, emptyScene, findPathToBase, validateRtsMatchState,
  validateSceneData,
  type RtsDatabase, type SceneData,
} from '@aether/engine-core';
import { RtsSession, isRtsScene } from '@aether/runtime';
import {
  runRtsAutoBot, validateRtsBotPlan, type RtsBotPlan,
} from '../src/bot.js';
import {
  EMBER_BOT_PLAN, EMBER_DB, FROST_BOT_PLAN, FROST_DB,
  buildEmberScene, buildFrostScene,
} from '../../../tools/build-g8-sample.mts';

function buildScene(db: RtsDatabase): SceneData {
  const created = createRtsMatch(db);
  if (!created.ok) throw new Error(created.message);
  const scene = emptyScene('rts-bot-test', 'RTS Bot Test');
  scene.entities['rts-match'] = {
    id: 'rts-match', name: 'RTS Match', parentId: null, tags: [],
    components: {
      Transform: { position: { x: 0, y: 0, z: 0 }, rotation: { x: 0, y: 0, z: 0 }, scale: { x: 1, y: 1, z: 1 } },
      RtsMatch: { database: structuredClone(db), match: created.state, enabled: true },
    },
  };
  return scene;
}

// Synthetic dataset for bot-mechanics tests: startGold covers
// only the first tower; wave 1 income unlocks the second.
const SYNTH_DB: RtsDatabase = {
  map: { width: 12, height: 7, blockedCells: [], spawnCells: [36], baseCells: [47] },
  towers: [{
    id: 'arrow', name: 'Arrow Tower', cost: 50, range: 3, damage: 23,
    fireIntervalSteps: 8, projectileSpeed: 1.2, sellRefundRatio: 0.7,
    levels: [{ cost: 40, damage: 36, range: 3.2, fireIntervalSteps: 7 }],
  }],
  enemies: [{ id: 'grunt', hp: 36, speed: 0.085, reward: 8, baseDamage: 1 }],
  waves: [
    { id: 's1', groups: [{ enemyId: 'grunt', count: 7, intervalSteps: 21, spawnIndex: 0 }] },
    { id: 's2', groups: [{ enemyId: 'grunt', count: 4, intervalSteps: 19, spawnIndex: 0 }] },
  ],
  economy: { startGold: 60, waveClearBonus: 25, baseHp: 5 },
};

describe('G8 rts autoBot plan validation', () => {
  it('accepts both sample plans', () => {
    expect(validateRtsBotPlan(EMBER_DB, EMBER_BOT_PLAN)).toEqual([]);
    expect(validateRtsBotPlan(FROST_DB, FROST_BOT_PLAN)).toEqual([]);
    expect(validateRtsBotPlan(SYNTH_DB, {
      buildOrder: [{ defId: 'arrow', cell: 29 }, { defId: 'arrow', cell: 53 }],
      upgrades: [{ cell: 29, targetLevel: 1 }],
    })).toEqual([]);
  });

  it('names illegal plans: unknown def, blocked/duplicate cells, would-block, unaffordable, bad upgrades', () => {
    const problems = (plan: RtsBotPlan): string => validateRtsBotPlan(SYNTH_DB, plan).join('\n');
    expect(problems({ buildOrder: [{ defId: 'nope', cell: 29 }] })).toContain('RTS_UNKNOWN_TOWER_DEF');
    expect(problems({ buildOrder: [{ defId: 'arrow', cell: 36 }] })).toContain('RTS_CELL_NOT_BUILDABLE');
    expect(problems({
      buildOrder: [{ defId: 'arrow', cell: 29 }, { defId: 'arrow', cell: 29 }],
    })).toContain('RTS_CELL_OCCUPIED');
    expect(problems({
      buildOrder: [{ defId: 'arrow', cell: 29 }],
      upgrades: [{ cell: 53, targetLevel: 1 }],
    })).toContain('RTS_BOT_PLAN_INVALID');
    expect(problems({
      buildOrder: [{ defId: 'arrow', cell: 29 }],
      upgrades: [{ cell: 29, targetLevel: 9 }],
    })).toContain('RTS_MAX_LEVEL');
    // 100 towers cost far more than start + all rewards + bonuses.
    const pricey: RtsBotPlan = {
      buildOrder: Array.from({ length: 100 }, (_, i) => ({ defId: 'arrow', cell: i })),
    };
    expect(problems(pricey)).toContain('RTS_BOT_PLAN_UNAFFORDABLE');
    // Corridor seal: one build on the only route cell.
    const corridor: RtsDatabase = {
      ...SYNTH_DB,
      map: {
        width: 5, height: 3,
        blockedCells: [0, 1, 2, 3, 4, 10, 11, 12, 13, 14],
        spawnCells: [5], baseCells: [9],
      },
    };
    expect(validateRtsBotPlan(corridor, { buildOrder: [{ defId: 'arrow', cell: 7 }] }).join('\n'))
      .toContain('RTS_PATH_WOULD_BLOCK');
  });
});

describe('G8 rts autoBot mechanics', () => {
  it('defers unaffordable builds to the next build phase, then wins', async () => {
    const plan: RtsBotPlan = {
      buildOrder: [{ defId: 'arrow', cell: 29 }, { defId: 'arrow', cell: 53 }],
      upgrades: [{ cell: 29, targetLevel: 1 }],
      waveBuildThreshold: 10_000, // wave-phase builds disabled: deferral must happen in build phase
    };
    const session = new RtsSession(buildScene(SYNTH_DB));
    const result = await runRtsAutoBot(session, SYNTH_DB, plan);
    expect(result.outcome).toBe('won');
    expect(result.failures).toEqual([]);
    expect(result.towersBuilt).toBe(2);
    expect(result.upgradesApplied).toBe(1);
    expect(result.wavesCleared).toBe(2);
    expect(session.rejections).toEqual([]);
    // The second tower's build settlement lands after wave 1
    // cleared (build phase 2), proving the deferral.
    const match = session.match();
    const builds = match.settlements.filter((s) => s.kind === 'build');
    expect(builds).toHaveLength(2);
    const wave1Bonus = match.settlements.find((s) => s.kind === 'wave-bonus' && s.refId === 'wave:0')!;
    expect(builds[1]!.step).toBeGreaterThanOrEqual(wave1Bonus.step);
    expect(validateRtsMatchState(match, SYNTH_DB)).toEqual([]);
  }, 120_000);

  it('builds during a wave once gold reaches the threshold', async () => {
    const plan: RtsBotPlan = {
      buildOrder: [{ defId: 'arrow', cell: 29 }, { defId: 'arrow', cell: 53 }],
      waveBuildThreshold: 0,
    };
    const session = new RtsSession(buildScene(SYNTH_DB));
    const result = await runRtsAutoBot(session, SYNTH_DB, plan);
    expect(result.outcome).toBe('won');
    expect(result.failures).toEqual([]);
    expect(result.towersBuilt).toBe(2);
    // A towerBuilt event falls strictly inside wave 1's window.
    const events = session.events;
    const waveStart = events.find((e) => e.kind === 'waveStarted')!;
    const waveClear = events.find((e) => e.kind === 'waveCleared')!;
    const midWaveBuild = events.some(
      (e) => e.kind === 'towerBuilt' && e.step > waveStart.step && e.step < waveClear.step,
    );
    expect(midWaveBuild).toBe(true);
  }, 120_000);

  it('records plan failures by name instead of stalling', async () => {
    // Cell 36 is the spawn cell: the core refuses by name; the
    // bot drops the entry, records it, and still finishes.
    const plan: RtsBotPlan = {
      buildOrder: [{ defId: 'arrow', cell: 36 }, { defId: 'arrow', cell: 29 }],
      waveBuildThreshold: 10_000,
    };
    const session = new RtsSession(buildScene(SYNTH_DB));
    const result = await runRtsAutoBot(session, SYNTH_DB, plan);
    expect(result.failures).toHaveLength(1);
    expect(result.failures[0]).toMatchObject({ action: 'build', cell: 36, code: 'RTS_CELL_NOT_BUILDABLE' });
    expect(result.towersBuilt).toBe(1);
    expect(['won', 'lost']).toContain(result.outcome);
  }, 120_000);
});

describe('G8 rts dual samples (autoBot completion)', () => {
  it('Ember Defense: autoBot wins with base intact, ledger conserved, deterministic', async () => {
    const run = async (): Promise<{ session: RtsSession; steps: number }> => {
      const session = new RtsSession(await buildEmberScene());
      const result = await runRtsAutoBot(session, EMBER_DB, EMBER_BOT_PLAN);
      expect(result.outcome).toBe('won');
      expect(result.failures).toEqual([]);
      expect(result.baseHp).toBeGreaterThan(0);
      expect(result.wavesCleared).toBe(EMBER_DB.waves.length);
      expect(result.towersBuilt).toBe(EMBER_BOT_PLAN.buildOrder.length);
      expect(result.upgradesApplied).toBe(7);
      expect(result.kills + result.leaks).toBe(106);
      expect(session.rejections).toEqual([]);
      const match = session.match();
      expect(validateRtsMatchState(match, EMBER_DB)).toEqual([]);
      // Ledger conservation, recomputed independently.
      const settled = match.settlements.reduce((n, s) => n + s.amount, 0);
      expect(match.gold).toBe(EMBER_DB.economy.startGold + settled);
      expect(match.baseHp).toBe(
        EMBER_DB.economy.baseHp - match.leakRecords.reduce((n, l) => n + l.baseDamage, 0),
      );
      expect(session.events.filter((e) => e.kind === 'waveCleared')).toHaveLength(EMBER_DB.waves.length);
      expect(session.events.filter((e) => e.kind === 'matchWon')).toHaveLength(1);
      console.log(`Ember Defense: steps=${result.steps} baseHp=${result.baseHp}/${EMBER_DB.economy.baseHp} gold=${result.gold} kills=${result.kills} leaks=${result.leaks} hash=${result.matchHash}`);
      return { session, steps: result.steps };
    };
    const a = await run();
    const b = await run();
    expect(b.session.matchHashNow()).toBe(a.session.matchHashNow());
    expect(b.steps).toBe(a.steps);
  }, 420_000);

  it('Frost Line (reuse dataset): autoBot wins with base intact, ledger conserved', async () => {
    const session = new RtsSession(await buildFrostScene());
    const result = await runRtsAutoBot(session, FROST_DB, FROST_BOT_PLAN);
    expect(result.outcome).toBe('won');
    expect(result.failures).toEqual([]);
    expect(result.baseHp).toBeGreaterThan(0);
    expect(result.wavesCleared).toBe(FROST_DB.waves.length);
    expect(result.towersBuilt).toBe(FROST_BOT_PLAN.buildOrder.length);
    expect(result.upgradesApplied).toBe(6);
    expect(result.kills + result.leaks).toBe(85);
    expect(session.rejections).toEqual([]);
    const match = session.match();
    expect(validateRtsMatchState(match, FROST_DB)).toEqual([]);
    const settled = match.settlements.reduce((n, s) => n + s.amount, 0);
    expect(match.gold).toBe(FROST_DB.economy.startGold + settled);
    expect(session.events.filter((e) => e.kind === 'waveCleared')).toHaveLength(FROST_DB.waves.length);
    // Both spawn points fed the match (dual-spawn convergence).
    expect(match.enemies.some((e) => e.spawnIndex === 0)).toBe(true);
    expect(match.enemies.some((e) => e.spawnIndex === 1)).toBe(true);
    console.log(`Frost Line: steps=${result.steps} baseHp=${result.baseHp}/${FROST_DB.economy.baseHp} gold=${result.gold} kills=${result.kills} leaks=${result.leaks} hash=${result.matchHash}`);
  }, 300_000);
});

describe('G8 rts sample scenes', () => {
  it('both scenes deep-validate, carry routes and bot plans, and share zero ids', async () => {
    const ember = await buildEmberScene();
    const frost = await buildFrostScene();
    for (const [scene, db, plan, prefix] of [
      [ember, EMBER_DB, EMBER_BOT_PLAN, 'ember'],
      [frost, FROST_DB, FROST_BOT_PLAN, 'frost'],
    ] as const) {
      expect(() => validateSceneData(structuredClone(scene))).not.toThrow();
      expect(isRtsScene(scene)).toBe(true);
      // Every spawn routes to the base; path segments + markers exist.
      for (const spawnCell of db.map.spawnCells) {
        const route = findPathToBase(db, spawnCell);
        expect(route.ok).toBe(true);
        if (route.ok) {
          expect(route.cells[0]).toBe(spawnCell);
          expect(db.map.baseCells).toContain(route.cells[route.cells.length - 1]);
        }
      }
      const ids = Object.keys(scene.entities);
      expect(ids.some((id) => id.startsWith(`${prefix}-path-`))).toBe(true);
      expect(ids.some((id) => id.startsWith(`${prefix}-obstacle-`))).toBe(true);
      expect(ids).toContain(`${prefix}-spawn-0`);
      expect(ids).toContain(`${prefix}-base-0`);
      for (const t of db.towers) expect(ids).toContain(`${prefix}-template-tower-${t.id}`);
      for (const e of db.enemies) expect(ids).toContain(`${prefix}-template-enemy-${e.id}`);
      // Scene settings carry the same bot plan the tests execute.
      const settings = scene.settings as { autoBot?: string; rtsSample?: { botPlan?: unknown; procedural?: boolean } };
      expect(settings.autoBot).toBe('rts');
      expect(settings.rtsSample?.procedural).toBe(true);
      expect(settings.rtsSample?.botPlan).toEqual(plan);
      // Wave sizes stay within the U3 sample bound.
      for (const wave of db.waves) {
        expect(wave.groups.reduce((n, g) => n + g.count, 0)).toBeLessThanOrEqual(40);
      }
    }
    // Zero shared ids across datasets (towers, enemies, waves).
    const emberIds = new Set([
      ...EMBER_DB.towers.map((t) => t.id),
      ...EMBER_DB.enemies.map((e) => e.id),
      ...EMBER_DB.waves.map((w) => w.id),
    ]);
    for (const id of [
      ...FROST_DB.towers.map((t) => t.id),
      ...FROST_DB.enemies.map((e) => e.id),
      ...FROST_DB.waves.map((w) => w.id),
    ]) {
      expect(emberIds.has(id)).toBe(false);
    }
    // Dataset shapes: Ember 20x14/5 waves/single spawn; Frost 4 waves/dual spawn.
    expect(EMBER_DB.map).toMatchObject({ width: 20, height: 14 });
    expect(EMBER_DB.map.spawnCells).toHaveLength(1);
    expect(EMBER_DB.waves).toHaveLength(5);
    expect(FROST_DB.map.spawnCells).toHaveLength(2);
    expect(FROST_DB.waves).toHaveLength(4);
  });

  it('Ember Defense keeps an alternate corridor when the primary is sealed', () => {
    const primary = findPathToBase(EMBER_DB, EMBER_DB.map.spawnCells[0]!);
    expect(primary.ok).toBe(true);
    // Seal the bottom corridor gate cells (13,11..13) = 233/253/273.
    const sealed = new Set([233, 253, 273]);
    const alternate = findPathToBase(EMBER_DB, EMBER_DB.map.spawnCells[0]!, sealed);
    expect(alternate.ok).toBe(true);
    if (primary.ok && alternate.ok) {
      expect(alternate.cells).not.toEqual(primary.cells);
      // The alternate uses the top corridor (row <= 2 at x=13).
      expect(alternate.cells.some((c) => c % 20 === 13 && Math.floor(c / 20) <= 2)).toBe(true);
    }
  });
});
