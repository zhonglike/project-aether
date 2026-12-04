// Build state records: BUILD GENERATED / PACKAGE VERIFIED / RELEASED are
// separate facts (review #21). RELEASED requires an explicit human action
// record — the pipeline never auto-releases.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export type BuildState = 'BUILD_GENERATED' | 'PACKAGE_VERIFIED' | 'RELEASED' | 'FAILED';

export interface BuildStateRecord {
  buildId: string;
  state: BuildState;
  at: string;
  detail?: string;
  /** For RELEASED: who confirmed (human), required. */
  releasedBy?: string;
}

export class BuildStateStore {
  constructor(private dir: string) { mkdirSync(dir, { recursive: true }); }

  private path(buildId: string): string { return join(this.dir, `${buildId}.json`); }

  read(buildId: string): BuildStateRecord[] {
    const p = this.path(buildId);
    if (!existsSync(p)) return [];
    try { return JSON.parse(readFileSync(p, 'utf8')) as BuildStateRecord[]; } catch { return []; }
  }

  append(rec: BuildStateRecord): BuildStateRecord[] {
    if (rec.state === 'RELEASED' && !rec.releasedBy) {
      throw new Error('RELEASED requires releasedBy (explicit human action); auto-release is forbidden');
    }
    const all = [...this.read(rec.buildId), rec];
    writeFileSync(this.path(rec.buildId), JSON.stringify(all, null, 2));
    return all;
  }

  current(buildId: string): BuildState | null {
    const all = this.read(buildId);
    return all.length ? all[all.length - 1]!.state : null;
  }
}
