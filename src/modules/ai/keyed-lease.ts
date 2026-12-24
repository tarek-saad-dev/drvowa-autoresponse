/**
 * In-process keyed lease for post-send memory work (fact extraction,
 * summary refresh). Two replies for the same customer/conversation can
 * finish near-simultaneously; without exclusion both would read the same
 * watermark, pay the model twice, and race the same fact rows. The lease
 * makes the second caller skip (status reported, watermark untouched) —
 * the next reply retries, so nothing is lost and no reply ever waits.
 *
 * Scope honesty: this is per-process. Cross-process safety rests on the
 * existing DB guards (monotonic watermark MERGE, ValidToUtc IS NULL
 * closes), which make a lost race a no-op rather than corruption; the
 * lease exists to avoid duplicate model spend and interleaved plans.
 * A lease auto-expires so a hung holder can never wedge a customer.
 */

export const KEYED_LEASE_TTL_MS = 120_000;

export type KeyedLease = {
  /** True when acquired; false when another holder owns the key. */
  tryAcquire: (key: string) => boolean;
  release: (key: string) => void;
  /** Test/observability: is the key currently held (unexpired)? */
  isHeld: (key: string) => boolean;
};

export function createKeyedLease(options?: {
  ttlMs?: number;
  now?: () => number;
}): KeyedLease {
  const ttlMs = options?.ttlMs ?? KEYED_LEASE_TTL_MS;
  const now = options?.now ?? (() => Date.now());
  const held = new Map<string, number>();
  return {
    tryAcquire(key) {
      const at = now();
      const expiresAt = held.get(key);
      if (expiresAt !== undefined && expiresAt > at) return false;
      held.set(key, at + ttlMs);
      return true;
    },
    release(key) {
      held.delete(key);
    },
    isHeld(key) {
      const expiresAt = held.get(key);
      return expiresAt !== undefined && expiresAt > now();
    },
  };
}
