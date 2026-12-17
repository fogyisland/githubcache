import { prisma } from '@/lib/db/client';
import { poolSize } from '@/lib/github/pool';
import { isPaused } from '@/lib/scheduler/state';
import { checkDrift, DRIFT_CHECK_TABLES } from '@/lib/database/drift-check';
import type { DriftResult } from '@/lib/database/drift-check';
import { env } from '@/lib/config/env';
import type { z } from 'zod';
import type { v1StatusSchema } from './schemas/v1-status';

const STARTED_AT = new Date().toISOString();

export type V1Status = z.infer<typeof v1StatusSchema>;

/**
 * Drift-probe cache.
 *
 * `checkDrift()` costs two extra round-trips — a `MAX(finished_at)` on
 * `_prisma_migrations` plus an `information_schema.TABLES` scan — and
 * `collectV1Status()` runs on every `/status` page render AND every
 * `/api/v1/status` hit. Status pages are exactly the kind of endpoint
 * uptime monitors poll on a fixed cadence, so paying for an
 * information_schema scan each time is wasteful: the schema only changes
 * when someone runs DDL, which a 30 s window cannot realistically miss.
 *
 * Override with `STATUS_DRIFT_CACHE_MS` (read directly, mirroring
 * `DRIFT_GRACE_MIN` in drift-check.ts). `0` disables the cache, which is
 * what tests that need a fresh probe should set.
 *
 * Kept OUTSIDE `checkDrift()` on purpose: the boot-time check
 * (`src/lib/database/startup.ts`) and the CLI (`scripts/db-drift-check.ts`)
 * must always probe fresh, and caching inside `checkDrift` would leak a
 * stale result across test files in the same worker.
 */
const DEFAULT_DRIFT_CACHE_MS = 30_000;

interface DriftCacheEntry {
  at: number;
  value: DriftResult | null;
}

let driftCache: DriftCacheEntry | null = null;

function driftCacheTtlMs(): number {
  const raw = process.env['STATUS_DRIFT_CACHE_MS'];
  if (raw === undefined || raw === '') return DEFAULT_DRIFT_CACHE_MS;
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed < 0) return DEFAULT_DRIFT_CACHE_MS;
  return parsed;
}

async function loadDrift(): Promise<DriftResult | null> {
  const ttl = driftCacheTtlMs();
  const now = Date.now();
  if (ttl > 0 && driftCache !== null && now - driftCache.at < ttl) {
    return driftCache.value;
  }
  const value = await checkDrift().catch(() => null);
  driftCache = { at: now, value };
  return value;
}

const DEFAULT_STATUS_CACHE_MS = 5_000;
let statusCache: { at: number; value: V1Status | null } | null = null;
let statusInFlight: Promise<V1Status | null> | null = null;

/** Test hook — clear the drift cache so the next call probes fresh. */
export function resetStatusDriftCache(): void {
  driftCache = null;
  statusCache = null;
  statusInFlight = null;
}

/**
 * Collects the same service-wide stats exposed by GET /api/v1/status, but
 * callable from server components / tests without an HTTP round-trip.
 *
 * Used by:
 *   - src/app/api/v1/status/route.ts (HTTP boundary)
 *   - src/app/docs/_components/live-status-widget.tsx (docs landing widget)
 *   - src/app/page.tsx (SSR initial data for StatsBar)
 *
 * Returns `null` when the DB is unreachable so the caller can decide whether
 * to render a degraded badge (widget) or return 503 (route).
 */
export async function collectV1Status(): Promise<V1Status | null> {
  const useCache = driftCacheTtlMs() > 0;
  const now = Date.now();
  if (useCache && statusCache !== null && now - statusCache.at < DEFAULT_STATUS_CACHE_MS) {
    return statusCache.value;
  }
  if (useCache && statusInFlight !== null) {
    return statusInFlight;
  }
  const run = collectV1StatusUncached().then((val) => {
    if (useCache) {
      statusCache = { at: Date.now(), value: val };
    }
    return val;
  });
  if (useCache) {
    statusInFlight = run.finally(() => {
      statusInFlight = null;
    });
    return statusInFlight;
  }
  return run;
}

async function collectV1StatusUncached(): Promise<V1Status | null> {
  let dbUp = false;
  try {
    await prisma.$queryRaw`SELECT 1`;
    dbUp = true;
  } catch {
    dbUp = false;
  }
  if (!dbUp) return null;

  // Run drift check and DB schema lookup in parallel with the rest of the
  // stat collection — they're independent queries. The drift probe is
  // cached (see loadDrift) so repeated status polls don't re-scan
  // information_schema.
  const driftPromise = loadDrift();

  const [repoGroups, queueGroups, tokens, doneLast24h, drift, dbName] =
    await Promise.all([
      prisma.repository.groupBy({ by: ['fetchStatus'], _count: true }),
      prisma.refreshJob.groupBy({ by: ['status'], _count: true }),
      prisma.githubToken.findMany({
        where: { status: 'active' },
        select: { requestsUsed: true, requestsLimit: true, resetAt: true },
      }),
      prisma.refreshJob.count({
        where: {
          status: 'done',
          updatedAt: { gte: new Date(Date.now() - 24 * 60 * 60_000) },
        },
      }),
      driftPromise,
      prisma.$queryRawUnsafe<{ db: string }[]>(
        'SELECT DATABASE() AS db',
      ).then((r) => r[0]?.db ?? null),
    ]);

  const repoCount = (s: string): number =>
    repoGroups.find((g) => g.fetchStatus === s)?._count ?? 0;
  const queueCount = (s: string): number =>
    queueGroups.find((g) => g.status === s)?._count ?? 0;

  const now = Date.now();
  const exhausted = tokens.filter(
    (t) =>
      t.requestsUsed >= t.requestsLimit &&
      t.resetAt !== null &&
      t.resetAt.getTime() > now,
  ).length;

  return {
    ok: true,
    db: 'up',
    database: dbName,
    drift:
      drift === null
        ? null
        : {
            ok: drift.ok,
            lastMigration: drift.lastFinishedAt?.toISOString() ?? null,
            graceMin: drift.graceMin,
            tablesScanned: drift.tablesScanned,
            tablesExpected: DRIFT_CHECK_TABLES.length,
            drifted: drift.drifted.map((d) => d.name),
            missing: drift.missing,
          },
    tokens: { active: poolSize(), exhausted, total: tokens.length, source: 'db' as const },
    queue: {
      pending: queueCount('pending'),
      in_progress: queueCount('in_progress'),
      done: doneLast24h,
      failed: queueCount('failed'),
    },
    repositories: {
      total: repoGroups.reduce((acc, g) => acc + g._count, 0),
      ok: repoCount('ok'),
      not_found: repoCount('not_found'),
      forbidden: repoCount('forbidden'),
      error: repoCount('error'),
    },
    scheduler: {
      paused: isPaused(),
      // M30.7c — expose scheduler config so clients can compute ETA on cache-miss.
      tick_ms: env.SCHEDULER_TICK_MS,
      batch_size: env.SCHEDULER_BATCH_SIZE,
    },
    version: {
      commit: process.env.GIT_COMMIT ?? 'unknown',
      startedAt: STARTED_AT,
      nodeVersion: process.version,
    },
    timestamp: new Date().toISOString(),
  };
}
