import { logger } from '@/lib/logger';
import { setTokenQuota } from './pool';

/**
 * M36 — Probe every active token's REAL rate-limit quota via
 * GitHub's `GET /rate_limit` endpoint.
 *
 * Why this exists: the in-memory pool's `requestsUsed` counter only
 * advances when our own scheduler / API makes a call. Once the
 * reset window passes, the pool still shows the token as exhausted
 * (`requestsUsed >= requestsLimit`) until the next real call
 * refreshes the counter. This creates a stale "100% used" display
 * on `/admin/github-tokens` even though the token has been reset
 * for hours.
 *
 * The health check periodically asks GitHub for the truth, then
 * writes it back via `setTokenQuota()` — a side-effect-free
 * alternative to `recordUsage()` that does NOT trip the
 * auto-disable logic (a legitimate remaining=0 is just "we hit our
 * hourly budget", not an abuse signal).
 *
 * Best-effort: per-token failures are logged and counted, never
 * thrown. One bad token must not block the others.
 */

export interface HealthCheckResult {
  checked: number;
  updated: number;
  failed: number;
}

export interface PoolEntryForHealthCheck {
  id: bigint;
  octokit: { rateLimit: { get: () => Promise<unknown> } };
}

export async function runHealthCheck(
  poolEntries: Iterable<PoolEntryForHealthCheck>,
): Promise<HealthCheckResult> {
  const entries = Array.from(poolEntries);
  if (entries.length === 0) {
    return { checked: 0, updated: 0, failed: 0 };
  }
  const results = await Promise.allSettled(
    entries.map(async (e) => {
      const res = (await e.octokit.rateLimit.get()) as {
        data?: { resources?: { core?: { remaining?: number; reset?: number } } };
      };
      const core = res.data?.resources?.core;
      if (!core || typeof core.remaining !== 'number' || typeof core.reset !== 'number') {
        throw new Error('rate_limit response missing resources.core');
      }
      await setTokenQuota(e.id, core.remaining, core.reset);
      return { id: e.id, remaining: core.remaining, reset: core.reset };
    }),
  );
  let updated = 0;
  let failed = 0;
  results.forEach((r, i) => {
    if (r.status === 'fulfilled') {
      updated += 1;
      logger.info(
        { tokenId: entries[i]!.id.toString(), remaining: r.value.remaining, reset: r.value.reset },
        'github token health check updated',
      );
    } else {
      failed += 1;
      logger.warn(
        { err: r.reason, tokenId: entries[i]!.id.toString() },
        'github token health check failed',
      );
    }
  });
  return { checked: entries.length, updated, failed };
}
