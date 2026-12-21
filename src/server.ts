import { createServer, type Server } from 'node:http';
import { fileURLToPath } from 'node:url';
import next from 'next';
import { env } from '@/lib/config/env';
import { logger } from '@/lib/logger';
import { initPool, shutdownPool } from '@/lib/github/pool';
import { startPoolWatcher, stopPoolWatcher } from '@/lib/github/pool-watcher';
import { startTokenHealthWatcher, stopTokenHealthWatcher } from '@/lib/github/token-health-watcher';
import { startScheduler, stopScheduler } from '@/lib/scheduler';
import { startupDatabaseChecks } from '@/lib/database/startup';
import { attachNextUpgradeHandler } from '@/lib/server/upgrade-handler';

// M28.bug17 — NODE_ENV is now set by `src/bootstrap.ts`, which runs
// BEFORE this module is dynamically imported. ES module imports are
// hoisted, so any NODE_ENV default in this file would run too late
// (Next.js reads NODE_ENV at module-load and ships
// react.development.js into the prod build if it sees 'development').

/**
 * Custom server entry — `npm run dev:server` boots this directly with
 * tsx (no `tsx watch`). Changes to most of `src/` are picked up by Next's
 * built-in dev HMR, but a few kinds of edits need a manual Ctrl+C +
 * restart:
 *
 *   1. `src/server.ts` itself (this file).
 *   2. `src/lib/db/client.ts` — Prisma client is a process-level singleton
 *      and the query engine DLL is loaded once at boot.
 *   3. `src/lib/github/pool.ts` — pool Map is module-level singleton
 *      (CLAUDE.md "Things that will trip you up" #4); changes won't
 *      take effect on the running process.
 *   4. `prisma/schema.prisma` or any new migration — `prisma generate`
 *      reloads the generated client; the runtime needs a fresh process
 *      to load it.
 *   5. `src/lib/config/env.ts` — env parsing runs once at boot.
 *
 * For everything else (admin pages, server components, API routes,
 * cache/, scheduler/ workers, github/ fetchers), Next's HMR rebuilds
 * the affected route automatically — no restart needed.
 *
 * If you change one of (1)–(5) above, Ctrl+C the running dev:server
 * and `npm run dev:server` again. There's intentionally no `watch` —
 * the double-rebuild cost (tsx restarts server.ts → Next detects
 * restart → recompiles middleware → full HMR cycle) outweighs the
 * occasional manual step.
 */

interface ServerHandle {
  server: ReturnType<typeof createServer>;
  scheduler: { stop(): void };
  shutdown(): Promise<void>;
}

/**
 * M39 — Listen with EADDRINUSE retry.
 *
 * Rationale: the 宝塔 Node project manager's "restart" runs
 * stop → start back-to-back. Our graceful shutdown (SIGTERM → flush
 * pool quota → close Prisma → "shutdown complete") takes hundreds of
 * milliseconds to a few seconds; if the manager starts the new process
 * inside that window, the old process still holds the port and the new
 * process dies with EADDRINUSE — the "stopped but never started"
 * symptom. Instead of failing, wait briefly and re-attempt the bind
 * until the previous owner releases it.
 *
 * Retry policy: 1s delay between attempts, up to EADDRINUSE_RETRIES
 * attempts total. EACCES and other bind errors are fatal immediately —
 * retrying a permission problem is pointless noise.
 */
const EADDRINUSE_RETRY_DELAY_MS = 1_000;
const EADDRINUSE_RETRIES = 10;

function listenWithRetry(server: Server, port: number): Promise<void> {
  return new Promise((resolve, reject) => {
    let attemptsLeft = EADDRINUSE_RETRIES;
    const tryListen = (): void => {
      server.once('error', onError);
      server.listen(port, onListening);
    };
    const onListening = (): void => {
      server.removeListener('error', onError);
      resolve();
    };
    const onError = (err: NodeJS.ErrnoException): void => {
      server.removeListener('error', onError);
      server.close();
      if (err.code === 'EADDRINUSE' && attemptsLeft > 0) {
        attemptsLeft -= 1;
        logger.warn(
          {
            port,
            attemptsLeft,
            retryInMs: EADDRINUSE_RETRY_DELAY_MS,
          },
          'port still held by the previous process — retrying listen (EADDRINUSE)',
        );
        setTimeout(tryListen, EADDRINUSE_RETRY_DELAY_MS);
        return;
      }
      reject(err);
    };
    tryListen();
  });
}

/**
 * Boot the production server: Next.js HTTP handler + scheduler + token pool.
 *
 * Idempotent: each call creates fresh resources. Tests should call this once
 * per test run, then shutdown() to clean up.
 *
 * Returns a ServerHandle with the underlying HTTP server (for port binding
 * inspection in tests) and a shutdown() method that orchestrates graceful
 * shutdown in dependency order:
 *   1. Stop accepting new HTTP requests (server.close)
 *   2. Stop scheduler (prevents new refresh jobs from claiming tokens)
 *   3. Flush + shutdown token pool (persists quota, clears persist interval)
 *   4. Close Prisma connection pool
 */
export async function bootServer(): Promise<ServerHandle> {
  const app = next({ dev: env.NODE_ENV !== 'production' });
  const handle = app.getRequestHandler();
  await app.prepare();

  // M28.bug16 — fresh deploys have no DATABASE_URL until /init runs.
  // Start the HTTP handler so the wizard is reachable, but skip the
  // scheduler + token pool (both need DB). After the operator runs
  // /init and restarts the process, full boot resumes.
  //
  // M32.6.1 — empty-DB guard. The common fresh-deploy case is the
  // operator copying .env.example (so DATABASE_URL is set) but running
  // `npm run start:server` before /init has created the schema. We
  // probe INFORMATION_SCHEMA.TABLES for the `users` table — that query
  // is metadata and never throws on a missing table, so the process
  // can still come up in setup mode. /init runs the migration step
  // (ensureFreshSchema) which creates the tables, and on the next
  // restart this probe succeeds and the full stack comes online.
  const dbUrlSet = !!process.env.DATABASE_URL;
  let dbReady = false;
  if (dbUrlSet) {
    try {
      const { prisma } = await import('@/lib/db/client');
      const rows = await prisma.$queryRaw<Array<{ count: bigint | number }>>`
        SELECT COUNT(*) AS count
        FROM INFORMATION_SCHEMA.TABLES
        WHERE TABLE_SCHEMA = DATABASE()
          AND TABLE_NAME = 'users'
      `;
      dbReady = Number(rows[0]?.count ?? 0) > 0;
      if (!dbReady) {
        logger.warn(
          'DATABASE_URL is set but the users table is missing — starting in setup mode. Run /init, then restart the server.',
        );
      }
    } catch (e) {
      logger.warn(
        { err: (e as Error).message },
        'DATABASE_URL is set but the DB probe failed — starting in setup mode.',
      );
      dbReady = false;
    }
  } else {
    logger.warn(
      'DATABASE_URL not set — starting in setup mode. Run /init, then restart the server.',
    );
  }
  if (dbReady) {
    await initPool();
    await startupDatabaseChecks();
    // M35 — start the background pool watcher that syncs the in-memory
    // pool with the github_tokens DB table every 30s. Catches DB-direct
    // inserts/updates that bypass the admin API.
    startPoolWatcher();
    // M36 — start the background token health watcher that periodically
    // probes every active GitHub PAT's real /rate_limit quota and writes
    // it back to the pool. Closes the "stale 100% used" bug after the
    // reset window passes. Default 30min, tunable via .env.
    startTokenHealthWatcher(env.GITHUB_TOKEN_HEALTHCHECK_INTERVAL_MS);
  }

  const scheduler = dbReady ? startScheduler() : { stop: () => undefined };

  const server = createServer((req, res) => handle(req, res));
  // M42 — dev-mode hot reload needs Next's WebSocket upgrade handler. Without
  // it the client bundle aborts with "Module is not available (weak
  // dependency)" and React never hydrates, so every client component stays
  // inert (the login form falls back to a native POST, the switches do
  // nothing). Production has no HMR client, so this only matters in dev.
  if (!attachNextUpgradeHandler(server, app)) {
    logger.warn(
      'Next did not expose an upgrade handler — dev hot reload (and therefore client hydration) may be broken',
    );
  }
  // M39 — EADDRINUSE retry instead of a hard crash: survives process
  // managers that start the replacement before the old process has
  // released the port (宝塔 stop→start race).
  await listenWithRetry(server, env.PORT);
  logger.info({ port: env.PORT, mode: dbReady ? 'full' : 'setup' }, 'listening');

  return {
    server,
    scheduler,
    async shutdown() {
      logger.info('shutting down');
      // 1. Stop accepting new connections (close existing after they finish)
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
      });
      // 2. Stop scheduler (no new refresh jobs)
      scheduler.stop();
      // 3. Stop pool watcher (M35) — stops the 30s reload interval so it
      // doesn't keep the event loop alive or fight the pool shutdown below.
      stopPoolWatcher();
      // 3a. Stop token health watcher (M36) — stops the periodic /rate_limit
      // probe interval. Runs BEFORE shutdownPool() so a tick can't try to
      // mutate the pool while persistQuota() is flushing.
      stopTokenHealthWatcher();
      // 4. Flush + shutdown token pool
      if (dbReady) {
        await shutdownPool();
        // 5. Close Prisma connection pool (imported lazily to avoid circular deps)
        const { prisma } = await import('@/lib/db/client');
        await prisma.$disconnect();
      }
      logger.info('shutdown complete');
    },
  };
}

/** Test helper — stops the singleton scheduler if started. */
export function shutdownScheduler(): void {
  stopScheduler();
}

// Production entrypoint: `src/bootstrap.ts` invokes bootServer() directly
// after setting NODE_ENV. Tests still import bootServer from this module
// without ever hitting the top-level block.
//
// (The previous version of this file had an `isMainModule` check that
// called bootServer() when invoked directly via `tsx src/server.ts`.
// That worked in dev but failed in prod — `next` reads NODE_ENV at
// module-load time, and the inline `process.env.NODE_ENV ??= ...`
// below it ran too late because ES module imports are hoisted. The
// new bootstrap.ts sets the env FIRST, then dynamic-imports this file
// and calls bootServer directly.)
//
// Dev entrypoint: `npm run dev:server` boots this file directly with tsx
// (NODE_ENV should be 'development' or unset — Next.js needs it BEFORE
// the `import next from 'next'` line above fires). The block below
// auto-invokes bootServer() when this file is the main module AND
// NODE_ENV is not 'production'. Production runs (start:server) bypass
// this block because bootstrap.ts already called bootServer() and the
// NODE_ENV is 'production' (which would otherwise fire a second boot).
const isMainModule = (() => {
  try {
    const argv1 = process.argv[1];
    if (!argv1) return false;
    // Loose equality covers both Windows backslash and POSIX slash.
    return argv1 === fileURLToPath(import.meta.url) || argv1.endsWith('src/server.ts');
  } catch {
    return false;
  }
})();

if (isMainModule && env.NODE_ENV !== 'production') {
  const handle = await bootServer();
  console.log(`[dev:server] listening on port ${env.PORT}`);

  const shutdown = async (signal: string): Promise<void> => {
    console.log(`[dev:server] received ${signal}`);
    try {
      await handle.shutdown();
    } catch (e) {
      console.error('[dev:server] shutdown error:', e);
    }
    process.exit(0);
  };

  process.on('SIGTERM', () => {
    void shutdown('SIGTERM');
  });
  process.on('SIGINT', () => {
    void shutdown('SIGINT');
  });
}
