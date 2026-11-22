import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

/**
 * M40.1 — `collectV1Status()` must not re-run the drift probe on every
 * call.
 *
 * `/status` and `/api/v1/status` are polled by uptime monitors, and each
 * `collectV1Status()` previously ran `checkDrift()` (an
 * `information_schema.TABLES` scan + a `_prisma_migrations` MAX) every
 * single time. The schema only changes on DDL, so the result is cached
 * for `STATUS_DRIFT_CACHE_MS` (default 30 s). `0` disables the cache so
 * a probe can be forced.
 *
 * The cache lives OUTSIDE `checkDrift()` so the boot check and CLI still
 * probe fresh — these tests pin that the caching is a property of
 * `collectV1Status`, not of the probe itself.
 */

const h = vi.hoisted(() => ({
  checkDrift: vi.fn(),
}));

vi.mock('@/lib/database/drift-check', () => ({
  checkDrift: h.checkDrift,
  DRIFT_CHECK_TABLES: ['users'],
}));

vi.mock('@/lib/db/client', () => ({
  prisma: {
    $queryRaw: vi.fn(async () => [{ '1': 1 }]),
    $queryRawUnsafe: vi.fn(async () => [{ db: 'test_db' }]),
    repository: { groupBy: vi.fn(async () => []) },
    refreshJob: {
      groupBy: vi.fn(async () => []),
      count: vi.fn(async () => 0),
    },
    githubToken: { findMany: vi.fn(async () => []) },
  },
}));

vi.mock('@/lib/github/pool', () => ({
  poolSize: vi.fn(() => 0),
}));

vi.mock('@/lib/scheduler/state', () => ({
  isPaused: vi.fn(() => false),
}));

vi.mock('@/lib/config/env', () => ({
  env: { SCHEDULER_TICK_MS: 1000, SCHEDULER_BATCH_SIZE: 1 },
}));

import { collectV1Status, resetStatusDriftCache } from '@/lib/api-docs/v1-status';

const DRIFT_RESULT = {
  ok: true,
  noMigrations: false,
  lastFinishedAt: new Date(0),
  graceMin: 5,
  database: 'test_db',
  tablesScanned: 1,
  missing: [],
  drifted: [],
  healthy: ['users'],
  error: null,
};

beforeEach(() => {
  resetStatusDriftCache();
  h.checkDrift.mockReset();
  h.checkDrift.mockResolvedValue(DRIFT_RESULT);
});

afterEach(() => {
  delete process.env['STATUS_DRIFT_CACHE_MS'];
  resetStatusDriftCache();
});

describe('collectV1Status drift cache (M40.1)', () => {
  it('reuses the drift probe across consecutive calls within the TTL', async () => {
    process.env['STATUS_DRIFT_CACHE_MS'] = '30000';

    await collectV1Status();
    await collectV1Status();
    await collectV1Status();

    expect(h.checkDrift).toHaveBeenCalledTimes(1);
  });

  it('re-probes when STATUS_DRIFT_CACHE_MS=0 disables the cache', async () => {
    process.env['STATUS_DRIFT_CACHE_MS'] = '0';

    await collectV1Status();
    await collectV1Status();

    expect(h.checkDrift).toHaveBeenCalledTimes(2);
  });

  it('re-probes after resetStatusDriftCache()', async () => {
    process.env['STATUS_DRIFT_CACHE_MS'] = '30000';

    await collectV1Status();
    resetStatusDriftCache();
    await collectV1Status();

    expect(h.checkDrift).toHaveBeenCalledTimes(2);
  });

  it('caches a probe failure as null instead of retrying every call', async () => {
    process.env['STATUS_DRIFT_CACHE_MS'] = '30000';
    h.checkDrift.mockRejectedValue(new Error('db hiccup'));

    const first = await collectV1Status();
    const second = await collectV1Status();

    expect(h.checkDrift).toHaveBeenCalledTimes(1);
    expect(first?.drift).toBeNull();
    expect(second?.drift).toBeNull();
  });

  it('still returns a fully-populated status payload from the cache path', async () => {
    process.env['STATUS_DRIFT_CACHE_MS'] = '30000';

    await collectV1Status();
    const status = await collectV1Status();

    expect(status).not.toBeNull();
    expect(status?.db).toBe('up');
    expect(status?.drift?.ok).toBe(true);
    expect(status?.drift?.tablesExpected).toBe(1);
  });
});
