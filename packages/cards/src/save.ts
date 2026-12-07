// G4 cards save slice: the match portion of a game save. A
// self-contained, integrity-hashed snapshot of the authoritative
// match state — zones, hidden hands/decks, RNG state, settlement
// records — so save/load restores the exact future sequence
// (next draw, next shuffle, next random effect) and never
// re-triggers a completed settlement (bridge #36 requirement 6).
// The database itself comes from the scene; the slice carries
// only match state + matchSeq and is validated against the
// scene database on load. Any defect is a named refusal; the
// caller keeps live state untouched.
import {
  canonicalStringify, sha256Hex, validateCardsMatch,
  type CardsDatabase, type CardsMatchState,
} from '@aether/engine-core';

export interface CardsSaveSlice {
  format: 1;
  match: CardsMatchState | null;
  matchSeq: number;
  /** sha256 of the canonical payload without this field. */
  integrity: string;
}

function payloadOf(slice: Omit<CardsSaveSlice, 'integrity'>): string {
  return canonicalStringify(slice);
}

export function encodeCardsSaveSlice(match: CardsMatchState | null, matchSeq: number): CardsSaveSlice {
  const base: Omit<CardsSaveSlice, 'integrity'> = {
    format: 1,
    match: match ? structuredClone(match) : null,
    matchSeq,
  };
  return { ...base, integrity: sha256Hex(payloadOf(base)) };
}

export type CardsDecodeResult =
  | { ok: true; slice: CardsSaveSlice }
  | { ok: false; error: string };

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

export function decodeCardsSaveSlice(raw: unknown, db: CardsDatabase): CardsDecodeResult {
  if (!isRecord(raw)) return { ok: false, error: 'cards save slice is not an object' };
  if (raw['format'] !== 1) return { ok: false, error: `cards save slice format ${String(raw['format'])} unsupported (expected 1)` };
  const { integrity, ...rest } = raw as Record<string, unknown>;
  if (typeof integrity !== 'string' || integrity.length === 0) return { ok: false, error: 'cards save slice missing integrity hash' };
  if (sha256Hex(canonicalStringify(rest)) !== integrity) {
    return { ok: false, error: 'cards save slice integrity hash mismatch (corrupt or tampered save)' };
  }
  const slice = raw as unknown as CardsSaveSlice;
  if (!Number.isInteger(slice.matchSeq) || slice.matchSeq < 0) {
    return { ok: false, error: 'cards save slice matchSeq invalid' };
  }
  if (slice.match !== null) {
    if (!isRecord(slice.match)) return { ok: false, error: 'cards save slice match is malformed' };
    const errors = validateCardsMatch(db, slice.match);
    if (errors.length > 0) return { ok: false, error: `cards save slice invalid: ${errors.slice(0, 5).join('; ')}` };
    if (slice.match.matchSeq > slice.matchSeq) {
      return { ok: false, error: 'cards save slice matchSeq behind match state (incoherent slice)' };
    }
  }
  return { ok: true, slice };
}
