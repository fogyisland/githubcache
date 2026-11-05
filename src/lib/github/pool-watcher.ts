import { reloadPool } from '@/lib/github/pool';
import { logger } from '@/lib/logger';

/**
 * M35 — Background watcher that syncs the in-memory token pool with the
 * `github_tokens` DB table. Polls every `intervalMs` and runs reloadPool()
 * if the DB state has changed since the last successful sync.
 *
 * Why this exists: the admin POST/PATCH/DELETE routes call reloadPool()
 * directly (immediate hot-reload). But operators can also insert/update
 * rows directly in the DB (or via another tool), bypassing the API
 * entirely. Without this watcher the pool stays stale until the next
 * process restart.
 *
 * The watcher is best-effort: a single failed poll logs and retries on
 * the next tick. We never throw out of the interval callback — that
 * would leave the process in a degraded state with no recovery path.
 *
 * Lifecycle: call `startPoolWatcher()` once at boot (from src/server.ts).
 * Call `stopPoolWatcher()` on graceful shutdown so the interval handle
 * doesn't keep the event loop alive after the HTTP server closes.
 */
const DEFAULT_INTERVAL_MS = 30_000;

const GHC_POOL_WATCHER_KEY = '__ghcPoolWatcher' as const;

interface GhcPoolWatcherGlobal {
  timer: ReturnType<typeof setInterval> | null;
  running: boolean;
}

function watcherGlobal(): GhcPoolWatcherGlobal {
  const gt = globalThis as unknown as Record<string, GhcPoolWatcherGlobal | undefined>;
  if (gt[GHC_POOL_WATCHER_KEY] === undefined) {
    gt[GHC_POOL_WATCHER_KEY] = { timer: null, running: false };
  }
  return gt[GHC_POOL_WATCHER_KEY]!;
}

function pollOnce(): Promise<void> {
  // Reentrancy guard: if a previous tick is still in flight when the
  // next interval fires, skip this tick. Otherwise concurrent reloads
  // could race (the API path's reloadPool + the watcher's reloadPool
  // both writing to the pool Map at the same time).
  const g = watcherGlobal();
  if (g.running) return Promise.resolve();
  g.running = true;
  return reloadPool()
    .then(() => {
      // success
    })
    .catch((e: unknown) => {
      logger.error({ err: e }, 'pool watcher reload failed');
    })
    .finally(() => {
      g.running = false;
    });
}

/**
 * Start the pool watcher. Idempotent: calling twice is a no-op (the
 * existing timer is left in place). Pass `intervalMs` to override the
 * default 30s poll cadence (mainly for tests).
 */
export function startPoolWatcher(intervalMs: number = DEFAULT_INTERVAL_MS): void {
  const g = watcherGlobal();
  if (g.timer !== null) return;
  g.timer = setInterval(() => {
    void pollOnce();
  }, intervalMs);
  // Don't keep the event loop alive solely for the watcher — graceful
  // shutdown must be able to exit. `stopPoolWatcher()` clears this.
  if (typeof g.timer.unref === 'function') g.timer.unref();
  logger.info({ intervalMs }, 'pool watcher started');
}

export function stopPoolWatcher(): void {
  const g = watcherGlobal();
  if (g.timer !== null) {
    clearInterval(g.timer);
    g.timer = null;
    logger.info('pool watcher stopped');
  }
}

/** Test helper — run one watcher poll synchronously, bypassing the interval. */
export async function tickPoolWatcher(): Promise<void> {
  await pollOnce();
}
