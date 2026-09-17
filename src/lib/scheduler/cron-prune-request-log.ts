import { env } from '@/lib/config/env';
import { pruneRequestLog } from './prune-request-log';

/**
 * M35 — cron wrapper that decides WHEN to call the prune function.
 *
 * Mirrors `cron-prune-events.ts` pattern: runs only in a specific UTC
 * window (00:15..00:19, fifteen minutes after the github_request_events
 * prune so they don't fight for the same DB connection).
 *
 * The setInterval cadence (default 1h) is just a delivery mechanism —
 * the actual schedule is decided by the UTC window check below.
 */
export async function runPruneRequestLogTick(now: Date = new Date()): Promise<void> {
  // Skip unless we're in the 00:15..00:19 UTC window.
  if (!(now.getUTCHours() === 0 && now.getUTCMinutes() >= 15 && now.getUTCMinutes() < 20)) {
    return;
  }
  await pruneRequestLog(env.REQUEST_LOG_RETENTION_DAYS);
}