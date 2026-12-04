// M32-ACTION-01 (methodology qa-matrix-v2-external-load) — external-load
// classification for QA matrix suite runs.
//
// Why this exists: the v1 matrix gate reused perf-lab's benchmark
// availability classification, which measures the *measuring process's*
// own CPU availability across measured spans. A benchmark frame loop
// busy-loops in-process, so availability reflects starvation. A QA
// matrix runner instead awaits a child process tree: the runner's own
// availability is ~0.00 by construction and the suite's CPU counts as
// "external" — every suite classified CONTAMINATED even on a quiet VM
// (evidence: docs/evidence/m32/matrix-report-contaminated-*.json,
// measuredAvailability 0.00 on all 7 suites, twice).
//
// v2 measures what actually threatens suite timing evidence: CPU
// consumed by everything EXCEPT the suite's own process tree, plus
// host steal time.
//   stealPct      = stealDelta / totalDelta * 100   (/proc/stat cpu line)
//   externalShare = max(0, busyDelta - treeBusy) / totalDelta
// where busyDelta excludes idle+iowait, totalDelta is all capacity
// ticks, and treeBusy is the suite process tree's accumulated CPU.
// VALID iff stealPct < 3% and externalShare < 15% (calibrated; see DEFAULT_EXTERNAL_LOAD_THRESHOLDS). Sampling failure
// (no /proc, unreadable aggregate, failed tree accounting) is
// INVALID — never silently VALID. The runner's own CPU is recorded
// (runnerBusyTicks) but, per the specified formula, counts toward
// external share; calibration shows it is <1% of capacity.
//
// Tree accounting (calibration round 2, 2026-12-05): /proc polling at
// 250ms undercounts tree CPU by ~0.3 cores on this VM — short-lived
// vitest workers spawn and die between polls (diagnostic: 594 of 647
// "external" ticks during engine-core were unattributed to any
// process; idle baseline external is only ~0.16 cores). Primary
// accounting is therefore cgroup v2 cpu.stat usage_usec: cumulative
// and exact, includes dead descendants. The suite child is spawned
// through a self-stopping sh wrapper so it can be moved into a
// dedicated cgroup before it can fork (race-free placement). /proc
// polling continues as cross-check (procTreeBusyTicks) and as the
// fallback when cgroup creation is unavailable; the method used is
// recorded per run (treeAccounting). A cgroup read failure after
// cgroup placement is INVALID, never a silent downgrade.
//
// This methodology governs the QA matrix only. perf-lab's formal
// benchmark methodology (methodologyHash) is unchanged.
//
// Known limits: in proc-poll fallback mode, processes that spawn and
// die between polls (250ms) are missed, undercounting treeBusy and
// overstating externalShare — conservative direction (may flag
// CONTAMINATED, never fakes VALID). Suite-induced asynchronous kernel
// work (writeback, reclaim) lands in external ticks under both
// methods; calibration bounds it well under the 15% gate. CLK_TCK is
// taken as 100 (verified on this VM class via getconf); it only
// affects tick conversions (cgroup usage_usec and runnerBusyTicks).
import { readdir, readFile, mkdir, writeFile, rmdir } from 'node:fs/promises';
import path from 'node:path';

export const MATRIX_METHODOLOGY = 'qa-matrix-v2-external-load';

export interface AggregateCpu {
  user: number;
  nice: number;
  system: number;
  idle: number;
  iowait: number;
  irq: number;
  softirq: number;
  steal: number;
}

/** Parse the aggregate `cpu ` line of /proc/stat. guest/guest_nice are
 * excluded: on Linux they are already included in user/nice. */
export function parseAggregateCpuLine(line: string): AggregateCpu | null {
  const parts = line.trim().split(/\s+/);
  if (parts[0] !== 'cpu' || parts.length < 9) return null;
  const n = parts.slice(1, 9).map((x) => Number(x));
  if (n.some((x) => !Number.isFinite(x) || x < 0)) return null;
  return { user: n[0]!, nice: n[1]!, system: n[2]!, idle: n[3]!, iowait: n[4]!, irq: n[5]!, softirq: n[6]!, steal: n[7]! };
}

export interface ProcEntry {
  pid: number;
  ppid: number;
  utimeTicks: number;
  stimeTicks: number;
  startTimeTicks: number;
}

/** Parse /proc/<pid>/stat. comm (field 2) may contain spaces and
 * parentheses, so fields are read after the LAST ')'. After comm the
 * 0-indexed fields are: state=0 (field 3), ppid=1 (4), utime=11 (14),
 * stime=12 (15), starttime=19 (22). */
export function parseProcStat(content: string): ProcEntry | null {
  const close = content.lastIndexOf(')');
  if (close < 0) return null;
  const pid = Number(content.slice(0, content.indexOf(' ')));
  if (!Number.isInteger(pid) || pid <= 0) return null;
  const f = content.slice(close + 2).split(/\s+/);
  if (f.length < 20) return null;
  const ppid = Number(f[1]);
  const utime = Number(f[11]);
  const stime = Number(f[12]);
  const startTime = Number(f[19]);
  if (![ppid, utime, stime, startTime].every((x) => Number.isFinite(x) && x >= 0)) return null;
  return { pid, ppid, utimeTicks: utime, stimeTicks: stime, startTimeTicks: startTime };
}

export interface ProcReader {
  /** Aggregate CPU ticks, or null when sampling failed. */
  readAggregateCpu(): Promise<AggregateCpu | null>;
  /** All processes, or null when sampling failed. */
  listProcesses(): Promise<ProcEntry[] | null>;
}

export function createFsProcReader(procRoot = '/proc'): ProcReader {
  return {
    async readAggregateCpu() {
      try {
        const text = await readFile(path.join(procRoot, 'stat'), 'utf8');
        const line = text.split('\n').find((l) => l.startsWith('cpu '));
        return line ? parseAggregateCpuLine(line) : null;
      } catch {
        return null;
      }
    },
    async listProcesses() {
      try {
        const names = await readdir(procRoot);
        const entries: ProcEntry[] = [];
        await Promise.all(names.filter((n) => /^\d+$/.test(n)).map(async (n) => {
          try {
            const e = parseProcStat(await readFile(path.join(procRoot, n, 'stat'), 'utf8'));
            if (e) entries.push(e);
          } catch { /* process exited mid-scan: normal, skip */ }
        }));
        return entries;
      } catch {
        return null;
      }
    },
  };
}

/** Accumulates the suite process tree's CPU: BFS descendants of the
 * root PID each poll, per-process (pid:starttime) maxima of
 * utime+stime. Keys are never removed, so exited processes keep their
 * final observed ticks; starttime distinguishes PID reuse. */
export class ProcessTreeTracker {
  private maxima = new Map<string, number>();
  constructor(private rootPid: number) {}

  observe(entries: ProcEntry[]): void {
    const children = new Map<number, ProcEntry[]>();
    for (const e of entries) {
      const list = children.get(e.ppid);
      if (list) list.push(e); else children.set(e.ppid, [e]);
    }
    const byPid = new Map(entries.map((e) => [e.pid, e]));
    const queue: number[] = [this.rootPid];
    const seen = new Set<number>();
    while (queue.length > 0) {
      const pid = queue.pop()!;
      if (seen.has(pid)) continue;
      seen.add(pid);
      const self = byPid.get(pid);
      if (self) {
        const key = `${self.pid}:${self.startTimeTicks}`;
        const ticks = self.utimeTicks + self.stimeTicks;
        if (ticks > (this.maxima.get(key) ?? -1)) this.maxima.set(key, ticks);
      }
      for (const c of children.get(pid) ?? []) queue.push(c.pid);
    }
  }

  treeBusyTicks(): number {
    let sum = 0;
    for (const v of this.maxima.values()) sum += v;
    return sum;
  }

  trackedCount(): number {
    return this.maxima.size;
  }
}

export interface ExternalLoadThresholds {
  /** Host steal ceiling, percent of total capacity ticks. */
  maxStealPct: number;
  /** External (non-suite-tree) busy share ceiling, fraction of capacity. */
  maxExternalShare: number;
}

/** Calibrated on this VM class (4 vCPU visible, ~1.5-core quota),
 * 2026-12-05 (docs/evidence/m32/action01-calibration.md):
 *   quiet matrix (14 suite samples, cgroup accounting):
 *     external share 4.1–10.9%, steal 0.59–1.88%
 *   2 external burners (7 samples): external share 24.9–35.9%,
 *     durations ~2x quiet (timing evidence destroyed)
 * The 15% ceiling sits above the quiet band (max 10.9%, +4.1pt
 * margin) and well below the burner band (min 24.9%, -9.9pt margin);
 * at <=11% external share suite durations varied <=5% run-to-run.
 * Steal 3%: quiet max 1.88%, host steal baseline ~0.45%. */
export const DEFAULT_EXTERNAL_LOAD_THRESHOLDS: ExternalLoadThresholds = {
  maxStealPct: 3,
  maxExternalShare: 0.15,
};

export type TreeAccounting = 'cgroup' | 'proc-poll';

export interface ExternalLoadResult {
  classification: 'VALID' | 'CONTAMINATED' | 'INVALID';
  reasons: string[];
  stealPct: number | null;
  externalShare: number | null;
  /** Suite tree CPU ticks from the primary accounting method. */
  treeBusyTicks: number;
  /** How treeBusyTicks was measured. */
  treeAccounting: TreeAccounting;
  /** /proc-poll estimate of tree CPU (cross-check; gated value in
   * proc-poll mode). Null when polling produced nothing. */
  procTreeBusyTicks: number | null;
  totalBusyTicks: number | null;
  totalCapacityTicks: number | null;
  stealTicks: number | null;
  /** Runner process CPU over the window (informational; counts toward
   * external share under the v2 formula). */
  runnerBusyTicks: number | null;
  polls: number;
  pollFailures: number;
  trackedProcesses: number;
  thresholds: ExternalLoadThresholds;
}

const round4 = (n: number) => Math.round(n * 10000) / 10000;

export function computeExternalLoad(input: {
  before: AggregateCpu | null;
  after: AggregateCpu | null;
  /** Primary tree accounting; null = accounting failed. */
  treeBusyTicks: number | null;
  treeAccounting: TreeAccounting;
  procTreeBusyTicks?: number | null;
  polls: number;
  pollFailures: number;
  trackedProcesses: number;
  runnerBusyTicks?: number | null;
  thresholds?: ExternalLoadThresholds;
}): ExternalLoadResult {
  const thresholds = input.thresholds ?? DEFAULT_EXTERNAL_LOAD_THRESHOLDS;
  const base = {
    treeBusyTicks: input.treeBusyTicks ?? 0,
    treeAccounting: input.treeAccounting,
    procTreeBusyTicks: input.procTreeBusyTicks ?? null,
    runnerBusyTicks: input.runnerBusyTicks ?? null,
    polls: input.polls,
    pollFailures: input.pollFailures,
    trackedProcesses: input.trackedProcesses,
    thresholds,
  };
  if (!input.before || !input.after) {
    return {
      ...base, classification: 'INVALID',
      reasons: ['aggregate /proc/stat sampling failed (before/after snapshot missing): external load cannot be ruled out'],
      stealPct: null, externalShare: null, totalBusyTicks: null, totalCapacityTicks: null, stealTicks: null,
    };
  }
  const d = (k: keyof AggregateCpu) => input.after![k] - input.before![k];
  const totalDelta = d('user') + d('nice') + d('system') + d('idle') + d('iowait') + d('irq') + d('softirq') + d('steal');
  if (!(totalDelta > 0)) {
    return {
      ...base, classification: 'INVALID',
      reasons: [`aggregate CPU tick delta not positive (${totalDelta}): sampling window invalid`],
      stealPct: null, externalShare: null, totalBusyTicks: null, totalCapacityTicks: totalDelta, stealTicks: d('steal'),
    };
  }
  if (input.treeBusyTicks === null) {
    return {
      ...base, classification: 'INVALID',
      reasons: [`suite tree CPU accounting failed (${input.treeAccounting}): suite CPU cannot be separated from external load`],
      stealPct: round4((d('steal') / totalDelta) * 100), externalShare: null,
      totalBusyTicks: totalDelta - d('idle') - d('iowait'), totalCapacityTicks: totalDelta, stealTicks: d('steal'),
    };
  }
  if (input.treeAccounting === 'proc-poll' && input.polls < 2) {
    return {
      ...base, classification: 'INVALID',
      reasons: [`insufficient process-tree polls (${input.polls} successful, ${input.pollFailures} failed): suite CPU cannot be separated from external load`],
      stealPct: round4((d('steal') / totalDelta) * 100), externalShare: null,
      totalBusyTicks: totalDelta - d('idle') - d('iowait'), totalCapacityTicks: totalDelta, stealTicks: d('steal'),
    };
  }
  const busyDelta = totalDelta - d('idle') - d('iowait');
  const stealPct = (d('steal') / totalDelta) * 100;
  const externalShare = Math.max(0, busyDelta - input.treeBusyTicks) / totalDelta;
  const contaminated: string[] = [];
  if (stealPct >= thresholds.maxStealPct) {
    contaminated.push(`host steal ${stealPct.toFixed(2)}% of capacity >= ${thresholds.maxStealPct}% ceiling (host throttled the VM during the run)`);
  }
  if (externalShare >= thresholds.maxExternalShare) {
    contaminated.push(`external CPU share ${(externalShare * 100).toFixed(1)}% of capacity >= ${(thresholds.maxExternalShare * 100).toFixed(0)}% ceiling (non-suite processes consumed ${Math.max(0, busyDelta - input.treeBusyTicks)} of ${totalDelta} capacity ticks)`);
  }
  const numbers = {
    stealPct: round4(stealPct), externalShare: round4(externalShare),
    totalBusyTicks: busyDelta, totalCapacityTicks: totalDelta, stealTicks: d('steal'),
  };
  if (contaminated.length > 0) return { ...base, ...numbers, classification: 'CONTAMINATED', reasons: contaminated };
  return {
    ...base, ...numbers, classification: 'VALID',
    reasons: [`external load within v2 thresholds: steal ${stealPct.toFixed(2)}% < ${thresholds.maxStealPct}%, external share ${(externalShare * 100).toFixed(1)}% < ${(thresholds.maxExternalShare * 100).toFixed(0)}% (suite tree ${input.treeBusyTicks} ticks of ${totalDelta} capacity ticks)`],
  };
}

const TICKS_PER_SECOND = 100; // CLK_TCK on this VM class (getconf CLK_TCK)

/** cgroup v2 operations, abstracted for tests. All return success
 * flags instead of throwing: cgroup unavailability selects the
 * proc-poll fallback, it never breaks a suite run. */
export interface CgroupFs {
  create(dir: string): Promise<boolean>;
  moveProcess(dir: string, pid: number): Promise<boolean>;
  readUsageUsec(dir: string): Promise<number | null>;
  killAll(dir: string): Promise<void>;
  remove(dir: string): Promise<void>;
}

export function createFsCgroup(): CgroupFs {
  return {
    async create(dir) {
      try { await mkdir(dir); return true; } catch { return false; }
    },
    async moveProcess(dir, pid) {
      try { await writeFile(path.join(dir, 'cgroup.procs'), String(pid)); return true; } catch { return false; }
    },
    async readUsageUsec(dir) {
      try {
        const text = await readFile(path.join(dir, 'cpu.stat'), 'utf8');
        const m = text.match(/^usage_usec\s+(\d+)/m);
        return m ? Number(m[1]) : null;
      } catch { return null; }
    },
    async killAll(dir) {
      try { await writeFile(path.join(dir, 'cgroup.kill'), '1'); } catch { /* best effort */ }
    },
    async remove(dir) {
      try { await rmdir(dir); } catch { /* best effort: empty cgroups are harmless */ }
    },
  };
}

let cgroupCounter = 0;

export class ExternalLoadMonitor {
  private reader: ProcReader;
  private cgroupFs: CgroupFs | null;
  private cgroupRoot: string;
  private pollIntervalMs: number;
  private thresholds: ExternalLoadThresholds;
  private before: AggregateCpu | null = null;
  private tracker: ProcessTreeTracker | null = null;
  private timer: ReturnType<typeof setInterval> | null = null;
  private polls = 0;
  private pollFailures = 0;
  private runnerStartUs: number | null = null;
  private cgroupDir: string | null = null;
  private cgroupPlaced = false;
  private rootPid: number | null = null;

  constructor(opts: { reader?: ProcReader; cgroupFs?: CgroupFs | null; cgroupRoot?: string; pollIntervalMs?: number; thresholds?: ExternalLoadThresholds } = {}) {
    this.reader = opts.reader ?? createFsProcReader();
    this.cgroupFs = opts.cgroupFs === undefined ? createFsCgroup() : opts.cgroupFs;
    this.cgroupRoot = opts.cgroupRoot ?? '/sys/fs/cgroup';
    this.pollIntervalMs = opts.pollIntervalMs ?? 250;
    this.thresholds = opts.thresholds ?? DEFAULT_EXTERNAL_LOAD_THRESHOLDS;
  }

  /** Snapshot aggregate CPU and prepare the suite cgroup (when
   * available) before the suite child spawns. */
  async start(): Promise<void> {
    this.before = await this.reader.readAggregateCpu();
    const proc = (globalThis as { process?: { cpuUsage?: () => { user: number; system: number }; pid?: number } }).process;
    const u = proc?.cpuUsage?.();
    this.runnerStartUs = u ? u.user + u.system : null;
    if (this.cgroupFs) {
      const dir = path.join(this.cgroupRoot, `aether-qa-${proc?.pid ?? 0}-${cgroupCounter++}`);
      if (await this.cgroupFs.create(dir)) this.cgroupDir = dir;
    }
  }

  /** Wrap the suite command for race-free cgroup placement: the sh
   * wrapper stops itself before exec, so attach() can move it into
   * the cgroup before any descendant can fork. Without a cgroup the
   * command is returned unchanged (proc-poll accounting). */
  wrapCommand(command: string[]): string[] {
    if (!this.cgroupDir) return command;
    return ['sh', '-c', 'kill -STOP $$; exec "$@"', 'aether-suite', ...command];
  }

  /** Attach to the spawned child: move into cgroup + SIGCONT (always
   * resumed, even on placement failure), start /proc polling. */
  attach(pid: number): void {
    this.rootPid = pid;
    this.tracker = new ProcessTreeTracker(pid);
    void this.pollOnce();
    this.timer = setInterval(() => { void this.pollOnce(); }, this.pollIntervalMs);
    (this.timer as { unref?: () => void }).unref?.();
    if (this.cgroupDir && this.cgroupFs) {
      const dir = this.cgroupDir;
      void (async () => {
        try {
          this.cgroupPlaced = await this.cgroupFs!.moveProcess(dir, pid);
        } finally {
          try { process.kill(pid, 'SIGCONT'); } catch { /* already gone */ }
        }
      })();
    }
  }

  /** Back-compat alias for attach(). */
  setRoot(pid: number): void {
    this.attach(pid);
  }

  async pollOnce(): Promise<void> {
    if (!this.tracker) return;
    const entries = await this.reader.listProcesses();
    if (entries === null) { this.pollFailures++; return; }
    this.tracker.observe(entries);
    this.polls++;
  }

  async stop(): Promise<ExternalLoadResult> {
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
    await this.pollOnce();
    const after = await this.reader.readAggregateCpu();
    const proc = (globalThis as { process?: { cpuUsage?: () => { user: number; system: number } } }).process;
    const u = proc?.cpuUsage?.();
    const runnerBusyTicks = u && this.runnerStartUs !== null
      ? Math.round((u.user + u.system - this.runnerStartUs) / (1_000_000 / TICKS_PER_SECOND))
      : null;
    const procTreeBusyTicks = this.tracker ? this.tracker.treeBusyTicks() : null;
    let treeBusyTicks: number | null;
    let treeAccounting: TreeAccounting;
    if (this.cgroupDir && this.cgroupFs && this.cgroupPlaced) {
      treeAccounting = 'cgroup';
      const usageUsec = await this.cgroupFs.readUsageUsec(this.cgroupDir);
      treeBusyTicks = usageUsec === null ? null : Math.round(usageUsec / (1_000_000 / TICKS_PER_SECOND));
      await this.cgroupFs.killAll(this.cgroupDir);
      await this.cgroupFs.remove(this.cgroupDir);
    } else {
      treeAccounting = 'proc-poll';
      treeBusyTicks = this.tracker ? procTreeBusyTicks : null;
      if (this.cgroupDir && this.cgroupFs) await this.cgroupFs.remove(this.cgroupDir);
    }
    return computeExternalLoad({
      before: this.before,
      after,
      treeBusyTicks,
      treeAccounting,
      procTreeBusyTicks,
      polls: this.polls,
      pollFailures: this.pollFailures,
      trackedProcesses: this.tracker?.trackedCount() ?? 0,
      runnerBusyTicks,
      thresholds: this.thresholds,
    });
  }
}
