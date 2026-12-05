// M35 AI translation layer (optional): proposals land in a review queue
// and are NEVER written to formal resources directly. A human approves
// or rejects per key; approval produces a new table version. Without
// Provider credentials the layer reports unavailable honestly and base
// localization is unaffected.

import { placeholderMismatch } from './format.js';
import type { LocaleId, LocaleTable, StringEntry } from './tables.js';

export interface TranslationProposal {
  id: string;
  key: string;
  locale: LocaleId;
  /** Current formal value (undefined if key untranslated). */
  current?: StringEntry | undefined;
  proposed: StringEntry;
  source: 'ai' | 'manual';
  providerId?: string | undefined;
  status: 'pending' | 'approved' | 'rejected';
  createdAt: string;
  decidedAt?: string;
  decidedBy?: string;
  /** Validation problems detected at proposal time (e.g. placeholders). */
  problems: string[];
}

export interface TranslationProvider {
  id: string;
  /** Honest capability: false when credentials are absent. */
  available(): boolean;
  translate(req: { key: string; fromLocale: LocaleId; toLocale: LocaleId; text: string }): Promise<string>;
}

/** Provider used when no credentials are configured: reports unavailable. */
export class UnavailableTranslationProvider implements TranslationProvider {
  readonly id = 'unavailable';
  available(): boolean { return false; }
  async translate(): Promise<string> {
    throw new Error('translation provider unavailable: no credentials configured');
  }
}

let proposalSeq = 0;

export class ReviewQueue {
  private proposals = new Map<string, TranslationProposal>();

  constructor(private base: LocaleTable) {}

  propose(input: {
    key: string;
    locale: LocaleId;
    proposed: StringEntry;
    source: 'ai' | 'manual';
    providerId?: string | undefined;
    current?: StringEntry | undefined;
  }): TranslationProposal {
    const problems: string[] = [];
    const baseEntry = this.base.entries[input.key];
    if (baseEntry === undefined) problems.push(`key '${input.key}' not in base locale '${this.base.locale}'`);
    else problems.push(...placeholderMismatch(baseEntry, input.proposed));
    const p: TranslationProposal = {
      id: `prop-${++proposalSeq}`,
      key: input.key,
      locale: input.locale,
      current: input.current,
      proposed: input.proposed,
      source: input.source,
      providerId: input.providerId,
      status: 'pending',
      createdAt: new Date().toISOString(),
      problems,
    };
    this.proposals.set(p.id, p);
    return p;
  }

  /**
   * Ask a provider for translations of the given keys and enqueue them.
   * Provider failure/unavailability never throws into game startup:
   * returns a status object instead.
   */
  async requestAiTranslations(
    provider: TranslationProvider,
    locale: LocaleId,
    keys: string[],
    currentTable?: LocaleTable,
  ): Promise<{ status: 'unavailable' | 'ok' | 'partial'; created: TranslationProposal[]; failures: { key: string; error: string }[] }> {
    if (!provider.available()) return { status: 'unavailable', created: [], failures: [] };
    const created: TranslationProposal[] = [];
    const failures: { key: string; error: string }[] = [];
    for (const key of keys) {
      const baseEntry = this.base.entries[key];
      if (typeof baseEntry !== 'string') {
        failures.push({ key, error: 'base entry missing or plural (AI path handles plain strings only)' });
        continue;
      }
      try {
        const text = await provider.translate({ key, fromLocale: this.base.locale, toLocale: locale, text: baseEntry });
        created.push(this.propose({ key, locale, proposed: text, source: 'ai', providerId: provider.id, current: currentTable?.entries[key] }));
      } catch (err) {
        failures.push({ key, error: err instanceof Error ? err.message : String(err) });
      }
    }
    return { status: failures.length ? 'partial' : 'ok', created, failures };
  }

  decide(id: string, decision: 'approved' | 'rejected', decidedBy: string): TranslationProposal | undefined {
    const p = this.proposals.get(id);
    if (!p || p.status !== 'pending') return undefined;
    p.status = decision;
    p.decidedAt = new Date().toISOString();
    p.decidedBy = decidedBy;
    return p;
  }

  list(status?: TranslationProposal['status']): TranslationProposal[] {
    return [...this.proposals.values()].filter((p) => !status || p.status === status);
  }

  /**
   * Apply approved proposals for a locale onto a table, producing a NEW
   * table version. The input table is not mutated; proposals with
   * validation problems are skipped and reported.
   */
  applyApproved(table: LocaleTable, newVersion: string): { table: LocaleTable; applied: string[]; skipped: string[] } {
    const entries = { ...table.entries };
    const applied: string[] = [];
    const skipped: string[] = [];
    for (const p of this.proposals.values()) {
      if (p.locale !== table.locale || p.status !== 'approved') continue;
      if (p.problems.length) { skipped.push(p.id); continue; }
      entries[p.key] = p.proposed;
      applied.push(p.id);
    }
    return { table: { locale: table.locale, version: newVersion, entries }, applied, skipped };
  }
}
