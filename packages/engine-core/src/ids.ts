// Identifier helpers. Persistent IDs are UUIDs; runtime IDs are uint32 (see world.ts).
//
// TD-050(2) entropy fail-closed (bridge #51 approved compatibility change):
// a persistent ID is only ever minted from a cryptographic random source.
// There is deliberately NO non-cryptographic fallback (the pre-#51
// Math.random assembly was removed): when no secure source is available,
// newUuid() throws a named PERSISTENCE_FAULT instead of silently minting a
// predictable/collision-prone substitute ID. This matches the Rust
// authority (os_random_uuid: OS random source failure -> transient
// PERSISTENCE_FAULT, never a downgraded ID). See
// docs/g15a/ENTROPY_FAILCLOSED_MIGRATION.md.
import { AetherError, ERR } from './errors.js';

function formatUuidV4(b: Uint8Array): string {
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
}

export function newUuid(): string {
  const c = globalThis.crypto as Crypto | undefined;
  const failures: string[] = [];
  // Tier 1: crypto.randomUUID (secure contexts; Node >= 19 global).
  if (c && typeof c.randomUUID === 'function') {
    try {
      const id = c.randomUUID();
      if (typeof id === 'string' && id.length > 0) return id;
      failures.push('crypto.randomUUID returned a non-string value');
    } catch (e) {
      failures.push(`crypto.randomUUID threw: ${(e as Error).message}`);
    }
  } else {
    failures.push('crypto.randomUUID missing');
  }
  // Tier 2: crypto.getRandomValues, hand-assembled RFC 4122 v4 (covers
  // environments with WebCrypto but no randomUUID).
  if (c && typeof c.getRandomValues === 'function') {
    try {
      const b = new Uint8Array(16);
      c.getRandomValues(b);
      return formatUuidV4(b);
    } catch (e) {
      failures.push(`crypto.getRandomValues threw: ${(e as Error).message}`);
    }
  } else {
    failures.push('crypto.getRandomValues missing');
  }
  // Tier 3: fail closed. Never substitute Math.random / time / counter IDs.
  throw new AetherError(
    ERR.PERSISTENCE_FAULT,
    'secure random source unavailable: crypto.randomUUID/getRandomValues missing or failing; refusing to mint a non-cryptographic ID',
    { entropyFailures: failures },
  );
}

export function isUuid(s: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);
}
