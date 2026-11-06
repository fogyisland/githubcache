import { prisma } from '@/lib/db/client';

/**
 * M39 perf — throttled lastUsedAt write for API keys.
 *
 * The API routes fire-and-forget `prisma.apiKey.update({ lastUsedAt })`
 * on EVERY request; a busy key churns one UPDATE per query for a column
 * whose only consumer is admin display (rough recency). This helper
 * writes at most once per THROTTLE_MS per key (in-memory TTL), so under
 * load the column is ~seconds stale instead of microseconds — which the
 * admin UI never needed.
 *
 * State is pinned to globalThis (same pattern as __ghcPool, M32.7) so
 * dev HMR / split-chunks isolation doesn't fork the map.
 */

const THROTTLE_MS = 60_000;

const g = globalThis as { __ghcLastUsedAtThrottle?: Map<string, number> };
function lastWritten(): Map<string, number> {
  if (!g.__ghcLastUsedAtThrottle) g.__ghcLastUsedAtThrottle = new Map();
  return g.__ghcLastUsedAtThrottle;
}

/**
 * Fire-and-forget lastUsedAt update, throttled to one write per minute
 * per key. Returns immediately; DB errors are logged, never thrown.
 */
export function touchApiKeyLastUsedAt(apiKeyId: bigint): void {
  const key = apiKeyId.toString();
  const map = lastWritten();
  const nowMs = Date.now();
  const prev = map.get(key);
  if (prev !== undefined && nowMs - prev < THROTTLE_MS) return;
  map.set(key, nowMs);
  void prisma.apiKey
    .update({ where: { id: apiKeyId }, data: { lastUsedAt: new Date() } })
    .catch((e: unknown) => {
      // Roll back the throttle marker so the next request retries the
      // write instead of staying silent for a full minute.
      map.delete(key);
      console.error(
        JSON.stringify({ level: 50, msg: 'lastUsedAt update failed', err: (e as Error).message }),
      );
    });
}

/** Test hook — clears throttle markers. */
export function __resetLastUsedThrottleForTests(): void {
  lastWritten().clear();
}
