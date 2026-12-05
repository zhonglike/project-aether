// Minimal, dependency-free semver implementation for plugin SDK /
// dependency compatibility ranges. Supports: exact (1.2.3), caret (^1.2.3),
// tilde (~1.2.3), comparators (>=, >, <=, <, =), wildcard (*, 1.x, 1.2.x),
// space-separated AND, and || alternatives. Pre-release/build metadata are
// parsed and compared per semver rules (pre-release < release).

export interface SemVer {
  major: number;
  minor: number;
  patch: number;
  prerelease: (string | number)[];
}

const SEMVER_RE = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

export function parseSemVer(input: string): SemVer | null {
  const m = SEMVER_RE.exec(input.trim());
  if (!m) return null;
  const prerelease = m[4]
    ? m[4].split('.').map((p) => (/^\d+$/.test(p) ? parseInt(p, 10) : p))
    : [];
  return { major: parseInt(m[1]!, 10), minor: parseInt(m[2]!, 10), patch: parseInt(m[3]!, 10), prerelease };
}

export function isValidSemVer(input: unknown): input is string {
  return typeof input === 'string' && parseSemVer(input) !== null;
}

export function compareSemVer(a: SemVer, b: SemVer): number {
  if (a.major !== b.major) return a.major - b.major;
  if (a.minor !== b.minor) return a.minor - b.minor;
  if (a.patch !== b.patch) return a.patch - b.patch;
  const ap = a.prerelease;
  const bp = b.prerelease;
  if (ap.length === 0 && bp.length === 0) return 0;
  if (ap.length === 0) return 1; // release > prerelease
  if (bp.length === 0) return -1;
  for (let i = 0; i < Math.max(ap.length, bp.length); i++) {
    const x = ap[i];
    const y = bp[i];
    if (x === undefined) return -1;
    if (y === undefined) return 1;
    if (x === y) continue;
    if (typeof x === 'number' && typeof y === 'number') return x - y;
    if (typeof x === 'number') return -1; // numeric < alphanumeric
    if (typeof y === 'number') return 1;
    return x < y ? -1 : 1;
  }
  return 0;
}

interface Comparator {
  op: '>=' | '>' | '<=' | '<' | '=';
  version: SemVer;
}

function parseComparator(token: string): Comparator[] | null {
  const t = token.trim();
  if (t === '' || t === '*' || t === 'x' || t === 'X') return [];
  // Wildcards: 1.x / 1.2.x / 1.* etc.
  const wild = /^(\d+)(?:\.(\d+|x|X|\*))?(?:\.(x|X|\*))?$/.exec(t);
  if (wild && (t.includes('x') || t.includes('X') || t.includes('*'))) {
    const major = parseInt(wild[1]!, 10);
    const minorRaw = wild[2];
    if (minorRaw === undefined || minorRaw === 'x' || minorRaw === 'X' || minorRaw === '*') {
      return [
        { op: '>=', version: { major, minor: 0, patch: 0, prerelease: [] } },
        { op: '<', version: { major: major + 1, minor: 0, patch: 0, prerelease: [] } },
      ];
    }
    const minor = parseInt(minorRaw, 10);
    return [
      { op: '>=', version: { major, minor, patch: 0, prerelease: [] } },
      { op: '<', version: { major, minor: minor + 1, patch: 0, prerelease: [] } },
    ];
  }
  const m = /^(\^|~|>=|<=|>|<|=)?\s*(.+)$/.exec(t);
  if (!m) return null;
  const op = m[1] ?? '=';
  const v = parseSemVer(m[2]!);
  if (!v) return null;
  if (op === '^') {
    // Caret: compatible with left-most non-zero component fixed.
    const upper: SemVer = v.major > 0
      ? { major: v.major + 1, minor: 0, patch: 0, prerelease: [] }
      : v.minor > 0
        ? { major: 0, minor: v.minor + 1, patch: 0, prerelease: [] }
        : { major: 0, minor: 0, patch: v.patch + 1, prerelease: [] };
    return [{ op: '>=', version: v }, { op: '<', version: upper }];
  }
  if (op === '~') {
    return [
      { op: '>=', version: v },
      { op: '<', version: { major: v.major, minor: v.minor + 1, patch: 0, prerelease: [] } },
    ];
  }
  return [{ op: op as Comparator['op'], version: v }];
}

function satisfiesComparators(version: SemVer, comparators: Comparator[]): boolean {
  for (const c of comparators) {
    const cmp = compareSemVer(version, c.version);
    switch (c.op) {
      case '>=': if (cmp < 0) return false; break;
      case '>': if (cmp <= 0) return false; break;
      case '<=': if (cmp > 0) return false; break;
      case '<': if (cmp >= 0) return false; break;
      case '=': if (cmp !== 0) return false; break;
    }
  }
  return true;
}

/** Parse a range into alternatives of comparator sets; null = invalid range. */
export function parseRange(range: string): Comparator[][] | null {
  if (typeof range !== 'string' || range.trim() === '') return null;
  const alternatives: Comparator[][] = [];
  for (const alt of range.split('||')) {
    const tokens = alt.trim().split(/\s+/).filter(Boolean);
    if (tokens.length === 0) return null;
    const set: Comparator[] = [];
    for (const tok of tokens) {
      const parsed = parseComparator(tok);
      if (parsed === null) return null;
      set.push(...parsed);
    }
    alternatives.push(set);
  }
  return alternatives;
}

export function isValidRange(range: unknown): range is string {
  return typeof range === 'string' && parseRange(range) !== null;
}

export function satisfiesRange(version: string, range: string): boolean {
  const v = parseSemVer(version);
  const parsed = parseRange(range);
  if (!v || !parsed) return false;
  return parsed.some((set) => satisfiesComparators(v, set));
}
