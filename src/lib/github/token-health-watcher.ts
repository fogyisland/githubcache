import { logger } from '@/lib/logger';
import { runHealthCheck, type HealthCheckResult, type PoolEntryForHealthCheck } from './token-health';

/**
 * M36 — Background watcher that periodically probes every active
 * GitHub token's real rate-limit quota and writes the result back
 * to the pool. Mirrors the M35 pool-watcher pattern.
 *
 * Why a separate interval (not folded into pool-watcher): the
 * 30-min cadence is too long to wait for quota resets, but too
 * short for db-direct token CRUD detection (which pool-watcher
 * handles every 30s). Different concerns, different intervals.
 */

const DEFAULT_INTERVAL_MS = 30 * 60 * 1_000; // 30 minutes

const GHC_TOKEN_HEALTH_WATCHER_KEY = '__ghcTokenHealthWatcher' as const;

interface GhcTokenHealthWatcherGlobal {
  timer: ReturnType<typeof setInterval> | null;
  running: boolean;
}

function watcherGlobal(): GhcTokenHealthWatcherGlobal {
  const gt = globalThis as unknown as Record<string, GhcTokenHealthWatcherGlobal | undefined>;
  if (gt[GHC_TOKEN_HEALTH_WATCHER_KEY] === undefined) {
    gt[GHC_TOKEN_HEALTH_WATCHER_KEY] = { timer: null, running: false };
  }
  return gt[GHC_TOKEN_HEALTH_WATCHER_KEY]!;
}

async function getPoolEntries(): Promise<PoolEntryForHealthCheck[]> {
  const { poolSize, forEachPoolEntry } = await import('./pool');
  if (poolSize() === 0) return [];
  const out: PoolEntryForHealthCheck[] = [];
  forEachPoolEntry((e) => {
    out.push({ id: e.id, octokit: e.octokit as PoolEntryForHealthCheck['octokit'] });
  });
  return out;
}

async function pollOnce(): Promise<HealthCheckResult | null> {
  const g = watcherGlobal();
  if (g.running) return null;
  g.running = true;
  try {
    const entries = await getPoolEntries();
    if (entries.length === 0) {
      logger.debug('token health watcher: pool empty, skipping');
      return { checked: 0, updated: 0, failed: 0 };
    }
    return await runHealthCheck(entries);
  } catch (e) {
    logger.error({ err: e }, 'token health check failed');
    return null;
  } finally {
    g.running = false;
  }
}

export function startTokenHealthWatcher(intervalMs: number = DEFAULT_INTERVAL_MS): void {
  const g = watcherGlobal();
  if (g.timer !== null) return;
  g.timer = setInterval(() => {
    void pollOnce();
  }, intervalMs);
  if (typeof g.timer.unref === 'function') g.timer.unref();
  logger.info({ intervalMs }, 'token health watcher started');
}

export function stopTokenHealthWatcher(): void {
  const g = watcherGlobal();
  if (g.timer !== null) {
    clearInterval(g.timer);
    g.timer = null;
    logger.info('token health watcher stopped');
  }
}

/** Test helper — run one watcher poll synchronously, bypassing the interval. */
export async function tickTokenHealthWatcher(): Promise<HealthCheckResult | null> {
  return await pollOnce();
}

/** Test helper — expose the globalThis slot for reentrancy assertions. */
export function _resetTokenHealthWatcherForTesting(): void {
  const g = watcherGlobal();
  g.timer = null;
  g.running = false;
}
