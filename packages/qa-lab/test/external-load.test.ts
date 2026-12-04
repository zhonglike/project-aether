// M32-ACTION-01: external-load classifier tests (methodology
// qa-matrix-v2-external-load) — /proc parsing, tree accumulation,
// classification math incl. boundaries, INVALID on sampling failure,
// and evaluateRun verdict semantics under the v2 classification.
import { describe, it, expect } from 'vitest';
import {
  parseAggregateCpuLine, parseProcStat, ProcessTreeTracker, computeExternalLoad,
  ExternalLoadMonitor, evaluateRun, MATRIX_METHODOLOGY,
  type AggregateCpu, type ProcEntry, type ProcReader, type ExternalLoadResult, type CgroupFs,
} from '../src/index.js';

const AGG = (over: Partial<AggregateCpu> = {}): AggregateCpu => ({
  user: 1000, nice: 0, system: 500, idle: 8000, iowait: 100, irq: 0, softirq: 50, steal: 10, ...over,
});

describe('M32-ACTION-01 external-load parsing', () => {
  it('M32-T140: aggregate cpu line parses; malformed lines rejected', () => {
    const a = parseAggregateCpuLine('cpu  125367 2533 33491 289511 16062 0 4031 3859 0 0');
    expect(a).toEqual({ user: 125367, nice: 2533, system: 33491, idle: 289511, iowait: 16062, irq: 0, softirq: 4031, steal: 3859 });
    expect(parseAggregateCpuLine('cpu0 1 2 3 4 5 6 7 8 9 0')).toBeNull();
    expect(parseAggregateCpuLine('cpu 1 2 3')).toBeNull();
    expect(parseAggregateCpuLine('cpu a b c d e f g h')).toBeNull();
    expect(parseAggregateCpuLine('')).toBeNull();
  });

  it('M32-T141: proc stat parses with spaces/parens in comm', () => {
    // fields after comm: state ppid pgrp session tty tpgid flags minflt
    // cminflt majflt cmajflt utime stime cutime cstime priority nice
    // threads itrealvalue starttime ...
    const line = '4242 (node (worker) x) S 100 4242 4242 0 -1 4194560 500 10 0 0 120 30 0 0 20 0 4 0 987654 1000000 100';
    const e = parseProcStat(line);
    expect(e).toEqual({ pid: 4242, ppid: 100, utimeTicks: 120, stimeTicks: 30, startTimeTicks: 987654 });
    expect(parseProcStat('garbage')).toBeNull();
    expect(parseProcStat('12 (x) S 1 2 3')).toBeNull();
  });
});

describe('M32-ACTION-01 process tree tracker', () => {
  const P = (pid: number, ppid: number, ticks: number, start = 1000): ProcEntry =>
    ({ pid, ppid, utimeTicks: ticks, stimeTicks: 0, startTimeTicks: start });

  it('M32-T142: descendants accumulated by maxima; non-tree ignored; exits retained', () => {
    const t = new ProcessTreeTracker(100);
    t.observe([P(100, 1, 10), P(101, 100, 50), P(102, 101, 20), P(999, 1, 5000)]);
    expect(t.treeBusyTicks()).toBe(80);
    expect(t.trackedCount()).toBe(3);
    // Later poll: 102 exited (absent), 101 grew, a new grandchild 103.
    t.observe([P(100, 1, 12), P(101, 100, 90), P(103, 101, 5), P(999, 1, 9000)]);
    expect(t.treeBusyTicks()).toBe(12 + 90 + 20 + 5);
    expect(t.trackedCount()).toBe(4);
  });

  it('M32-T143: PID reuse distinguished by starttime; root missing tolerated', () => {
    const t = new ProcessTreeTracker(100);
    t.observe([P(100, 1, 10, 1000), P(101, 100, 40, 2000)]);
    // 101 dies, pid reused by a new process (different starttime).
    t.observe([P(100, 1, 15, 1000), P(101, 100, 3, 3000)]);
    expect(t.treeBusyTicks()).toBe(15 + 40 + 3);
    expect(t.trackedCount()).toBe(3);
    const empty = new ProcessTreeTracker(555);
    empty.observe([P(1, 0, 10)]);
    expect(empty.treeBusyTicks()).toBe(0);
    expect(empty.trackedCount()).toBe(0);
  });
});

describe('M32-ACTION-01 classification math', () => {
  // Window: total 10000 ticks capacity. before: AGG() sums 9660.
  const before = AGG();
  const after = (over: Partial<AggregateCpu>): AggregateCpu => AGG({
    user: 1000 + 3000, system: 500 + 500, idle: 8000 + 6400, iowait: 100, softirq: 50, steal: 10 + 100, ...over,
  });
  // after(): total delta = 3000+500+6400+100 = 10000; busy = 3600; steal 1%.

  it('M32-T144: quiet suite-dominated window -> VALID with raw numbers', () => {
    const r = computeExternalLoad({ before, after: after({}), treeBusyTicks: 3400, treeAccounting: 'cgroup', procTreeBusyTicks: 2900, polls: 40, pollFailures: 0, trackedProcesses: 6, runnerBusyTicks: 40 });
    expect(r.classification).toBe('VALID');
    expect(r.stealPct).toBe(1);
    expect(r.externalShare).toBe(0.02); // (3600-3400)/10000
    expect(r.totalCapacityTicks).toBe(10000);
    expect(r.totalBusyTicks).toBe(3600);
    expect(r.reasons[0]).toContain('external load within v2 thresholds');
  });

  it('M32-T145: external burners -> CONTAMINATED on external share; steal gate independent', () => {
    // busy 3600 but tree only 800: external share 28%.
    const r = computeExternalLoad({ before, after: after({}), treeBusyTicks: 800, treeAccounting: 'cgroup', polls: 40, pollFailures: 0, trackedProcesses: 6 });
    expect(r.classification).toBe('CONTAMINATED');
    expect(r.externalShare).toBe(0.28);
    expect(r.reasons[0]).toContain('external CPU share 28.0%');
    // Steal alone: steal delta 500 of 10000 = 5% while tree dominates busy.
    const s = computeExternalLoad({
      before, after: after({ steal: 10 + 500, idle: 8000 + 6000 }), treeBusyTicks: 3800, treeAccounting: 'cgroup', polls: 40, pollFailures: 0, trackedProcesses: 6,
    });
    expect(s.classification).toBe('CONTAMINATED');
    expect(s.stealPct).toBe(5);
    expect(s.reasons[0]).toContain('host steal 5.00%');
  });

  it('M32-T146: thresholds are strict (<); tree overcount clamps external share at 0', () => {
    // externalShare exactly 0.15 -> CONTAMINATED.
    const at = computeExternalLoad({ before, after: after({}), treeBusyTicks: 2100, treeAccounting: 'proc-poll', polls: 10, pollFailures: 0, trackedProcesses: 2 });
    expect(at.externalShare).toBe(0.15);
    expect(at.classification).toBe('CONTAMINATED');
    // stealPct exactly 3 -> CONTAMINATED.
    const st = computeExternalLoad({ before, after: after({ steal: 10 + 300, idle: 8000 + 6200 }), treeBusyTicks: 3600, treeAccounting: 'proc-poll', polls: 10, pollFailures: 0, trackedProcesses: 2 });
    expect(st.stealPct).toBe(3);
    expect(st.classification).toBe('CONTAMINATED');
    // treeBusy > busyDelta (poll-boundary accounting) -> share clamps to 0, still VALID.
    const over = computeExternalLoad({ before, after: after({}), treeBusyTicks: 9999, treeAccounting: 'proc-poll', polls: 10, pollFailures: 0, trackedProcesses: 2 });
    expect(over.externalShare).toBe(0);
    expect(over.classification).toBe('VALID');
  });

  it('M32-T147: sampling failures -> INVALID, never silently VALID', () => {
    const noAgg = computeExternalLoad({ before: null, after: after({}), treeBusyTicks: 3400, treeAccounting: 'cgroup', polls: 40, pollFailures: 0, trackedProcesses: 6 });
    expect(noAgg.classification).toBe('INVALID');
    expect(noAgg.stealPct).toBeNull();
    const noPolls = computeExternalLoad({ before, after: after({}), treeBusyTicks: 0, treeAccounting: 'proc-poll', polls: 1, pollFailures: 30, trackedProcesses: 0 });
    expect(noPolls.classification).toBe('INVALID');
    expect(noPolls.reasons[0]).toContain('insufficient process-tree polls');
    const flat = computeExternalLoad({ before, after: before, treeBusyTicks: 0, treeAccounting: 'proc-poll', polls: 5, pollFailures: 0, trackedProcesses: 0 });
    expect(flat.classification).toBe('INVALID');
  });
});

describe('M32-ACTION-01 monitor with injected reader', () => {
  it('M32-T148: start/setRoot/poll/stop produce a classified result', async () => {
    let aggCalls = 0;
    let listCalls = 0;
    const reader: ProcReader = {
      async readAggregateCpu() {
        aggCalls++;
        return aggCalls === 1 ? AGG() : AGG({ user: 4000, system: 1000, idle: 14400, steal: 110 });
      },
      async listProcesses() {
        listCalls++;
        return [
          { pid: 100, ppid: 1, utimeTicks: 100 * listCalls, stimeTicks: 0, startTimeTicks: 7 },
          { pid: 101, ppid: 100, utimeTicks: 500 * listCalls, stimeTicks: 0, startTimeTicks: 8 },
          { pid: 999, ppid: 1, utimeTicks: 99999, stimeTicks: 0, startTimeTicks: 9 },
        ];
      },
    };
    const m = new ExternalLoadMonitor({ reader, cgroupFs: null, pollIntervalMs: 60_000 });
    await m.start();
    m.setRoot(100);
    await m.pollOnce();
    await m.pollOnce();
    const r = await m.stop();
    expect(r.polls).toBeGreaterThanOrEqual(3);
    expect(r.trackedProcesses).toBe(2);
    expect(r.treeBusyTicks).toBeGreaterThan(0);
    expect(['VALID', 'CONTAMINATED']).toContain(r.classification);
    expect(r.totalCapacityTicks).toBe(10000);
  });

  it('M32-T149: reader failure throughout -> INVALID', async () => {
    const reader: ProcReader = {
      async readAggregateCpu() { return null; },
      async listProcesses() { return null; },
    };
    const m = new ExternalLoadMonitor({ reader, cgroupFs: null, pollIntervalMs: 60_000 });
    await m.start();
    m.setRoot(100);
    const r = await m.stop();
    expect(r.classification).toBe('INVALID');
    expect(r.pollFailures).toBeGreaterThan(0);
  });
});

describe('M32-ACTION-01 evaluateRun under v2 classification', () => {
  const ext = (classification: ExternalLoadResult['classification']): ExternalLoadResult => ({
    classification,
    reasons: [`v2 ${classification}`],
    stealPct: classification === 'INVALID' ? null : 0.5,
    externalShare: classification === 'INVALID' ? null : 0.02,
    treeBusyTicks: 3000, treeAccounting: 'cgroup', procTreeBusyTicks: 2600, totalBusyTicks: 3200, totalCapacityTicks: 10000, stealTicks: 50,
    runnerBusyTicks: 30, polls: 20, pollFailures: 0, trackedProcesses: 5,
    thresholds: { maxStealPct: 3, maxExternalShare: 0.15 },
  });
  const budget = { suite: 's', budgetMs: 1000, basis: 'test basis' };
  const base = { suite: 's', completed: true, timedOut: false, exitCode: 0, durationMs: 500, load: null };

  it('M32-T150: verdict semantics preserved (pass/correctness/performance/contamination/infra)', () => {
    expect(MATRIX_METHODOLOGY).toBe('qa-matrix-v2-external-load');
    expect(evaluateRun({ ...base, externalLoad: ext('VALID') }, budget).verdict).toBe('pass');
    expect(evaluateRun({ ...base, exitCode: 1, externalLoad: ext('VALID') }, budget).verdict).toBe('correctness');
    expect(evaluateRun({ ...base, durationMs: 2000, externalLoad: ext('VALID') }, budget).verdict).toBe('performance');
    expect(evaluateRun({ ...base, exitCode: 1, externalLoad: ext('CONTAMINATED') }, budget).verdict).toBe('contamination');
    expect(evaluateRun({ ...base, durationMs: 9999, externalLoad: ext('CONTAMINATED') }, budget).verdict).toBe('contamination');
    const inv = evaluateRun({ ...base, exitCode: 1, externalLoad: ext('INVALID') }, budget);
    expect(inv.verdict).toBe('contamination');
    expect(inv.environmentClass).toBe('INVALID');
    expect(inv.reasons.join(' ')).toContain('environment sampling failed');
    expect(evaluateRun({ ...base, timedOut: true, exitCode: null, completed: false, externalLoad: ext('VALID') }, budget).verdict).toBe('infra');
  });
});

describe('M32-ACTION-01 cgroup tree accounting', () => {
  const fakeReader = (): ProcReader => {
    let aggCalls = 0;
    return {
      async readAggregateCpu() {
        aggCalls++;
        return aggCalls === 1 ? AGG() : AGG({ user: 4000, system: 1000, idle: 14400, steal: 110 });
      },
      async listProcesses() {
        return [{ pid: 100, ppid: 1, utimeTicks: 100, stimeTicks: 0, startTimeTicks: 7 }];
      },
    };
  };
  const fakeCgroup = (over: Partial<CgroupFs> = {}): CgroupFs & { moved: number[] } => {
    const moved: number[] = [];
    return {
      moved,
      async create() { return true; },
      async moveProcess(_dir, pid) { moved.push(pid); return true; },
      async readUsageUsec() { return 34_000_000; }, // 3400 ticks
      async killAll() {},
      async remove() {},
      ...over,
    };
  };

  it('M32-T151: wrapCommand stops-then-execs only when a cgroup exists', async () => {
    const withCg = new ExternalLoadMonitor({ reader: fakeReader(), cgroupFs: fakeCgroup(), cgroupRoot: '/cg', pollIntervalMs: 60_000 });
    expect(withCg.wrapCommand(['pnpm', 'test'])).toEqual(['pnpm', 'test']); // before start: no cgroup yet
    await withCg.start();
    expect(withCg.wrapCommand(['pnpm', 'test'])).toEqual(['sh', '-c', 'kill -STOP $$; exec "$@"', 'aether-suite', 'pnpm', 'test']);
    const noCg = new ExternalLoadMonitor({ reader: fakeReader(), cgroupFs: null, pollIntervalMs: 60_000 });
    await noCg.start();
    expect(noCg.wrapCommand(['pnpm', 'test'])).toEqual(['pnpm', 'test']);
  });

  it('M32-T152: cgroup usage is the gated tree CPU; proc estimate kept as cross-check', async () => {
    const cg = fakeCgroup();
    const m = new ExternalLoadMonitor({ reader: fakeReader(), cgroupFs: cg, cgroupRoot: '/cg', pollIntervalMs: 60_000 });
    await m.start();
    m.attach(100);
    await m.pollOnce();
    const r = await m.stop();
    expect(cg.moved).toEqual([100]);
    expect(r.treeAccounting).toBe('cgroup');
    expect(r.treeBusyTicks).toBe(3400);
    expect(r.procTreeBusyTicks).toBe(100);
    expect(r.classification).toBe('VALID'); // busy 3600, tree 3400 -> ext 2%
  });

  it('M32-T153: cgroup read failure after placement -> INVALID (no silent downgrade)', async () => {
    const cg = fakeCgroup({ async readUsageUsec() { return null; } });
    const m = new ExternalLoadMonitor({ reader: fakeReader(), cgroupFs: cg, cgroupRoot: '/cg', pollIntervalMs: 60_000 });
    await m.start();
    m.attach(100);
    const r = await m.stop();
    expect(r.classification).toBe('INVALID');
    expect(r.reasons[0]).toContain('tree CPU accounting failed (cgroup)');
  });

  it('M32-T154: placement failure falls back to proc-poll accounting, recorded', async () => {
    const cg = fakeCgroup({ async moveProcess() { return false; } });
    const m = new ExternalLoadMonitor({ reader: fakeReader(), cgroupFs: cg, cgroupRoot: '/cg', pollIntervalMs: 60_000 });
    await m.start();
    m.attach(100);
    await m.pollOnce();
    const r = await m.stop();
    expect(r.treeAccounting).toBe('proc-poll');
    expect(r.treeBusyTicks).toBe(100);
    expect(r.classification).toBe('CONTAMINATED'); // busy 3600 vs tree 100 -> ext 35%
  });

  it('M32-T155: computeExternalLoad cgroup mode does not require polls', () => {
    const before = AGG();
    const after = AGG({ user: 4000, system: 1000, idle: 14400, steal: 110 });
    const r = computeExternalLoad({ before, after, treeBusyTicks: 3400, treeAccounting: 'cgroup', polls: 0, pollFailures: 5, trackedProcesses: 0 });
    expect(r.classification).toBe('VALID');
    const bad = computeExternalLoad({ before, after, treeBusyTicks: null, treeAccounting: 'cgroup', polls: 40, pollFailures: 0, trackedProcesses: 3 });
    expect(bad.classification).toBe('INVALID');
  });
});
