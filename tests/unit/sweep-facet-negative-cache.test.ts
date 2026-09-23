import { describe, it, expect, vi, beforeEach } from 'vitest';

// M27.5.b — per-facet sweep MUST skip repos whose facet previously
// 404'd, otherwise the sweep enqueues the same facet job every
// cadence window forever (24h for releases/branches) — burning pool
// quota for zero useful work.
//
// The 404 marker is the M32.7.9 contract: a `refresh_jobs` row with
// status='failed' AND lastError startsWith 'not_found:' is the
// canonical negative-cache signal (see src/lib/cache/lookup.ts
// findNotFoundJob, line 73-87). The core sweep's 404 path already
// writes that marker; the per-facet 404 path used to write a raw
// `e.message` instead — this regression guard pins the where-clause
// shape so the sweep short-circuits both flavors.

const envState = vi.hoisted(() => ({
  values: { LOG_LEVEL: 'info', NODE_ENV: 'test' } as Record<string, unknown>,
}));

vi.mock('@/lib/config/env', () => ({
  get env() {
    return envState.values;
  },
}));

const findManyMock = vi.fn();
const createManyMock = vi.fn();
vi.mock('@/lib/db/client', () => ({
  get prisma() {
    return {
      repository: { findMany: findManyMock },
      refreshJob: { createMany: createManyMock },
    };
  },
}));

import { coreSweep, releasesSweep, branchesSweep } from '@/lib/scheduler/sweep';

describe('M27.5.b per-facet sweep — facet-level negative-cache filter', () => {
  beforeEach(() => {
    findManyMock.mockReset();
    createManyMock.mockReset();
    createManyMock.mockResolvedValue({ count: 0 });
    findManyMock.mockResolvedValue([]);
    envState.values = {};
  });

  it('coreSweep where clause excludes repos with a prior failed core job marked not_found:', async () => {
    findManyMock.mockResolvedValue([]);
    envState.values = { SCHEDULER_CORE_SWEEP_HOURS: 168 };
    await coreSweep();
    const where = findManyMock.mock.calls[0]![0].where;
    expect(where.refreshJobs).toEqual({
      none: {
        kind: 'core',
        status: 'failed',
        lastError: { startsWith: 'not_found:' },
      },
    });
  });

  it('releasesSweep where clause excludes repos with a prior failed releases job marked not_found:', async () => {
    findManyMock.mockResolvedValue([]);
    envState.values = { SCHEDULER_RELEASES_SWEEP_HOURS: 24 };
    await releasesSweep();
    const where = findManyMock.mock.calls[0]![0].where;
    expect(where.refreshJobs).toEqual({
      none: {
        kind: 'releases',
        status: 'failed',
        lastError: { startsWith: 'not_found:' },
      },
    });
  });

  it('branchesSweep where clause excludes repos with a prior failed branches job marked not_found:', async () => {
    findManyMock.mockResolvedValue([]);
    envState.values = { SCHEDULER_BRANCHES_SWEEP_HOURS: 24 };
    await branchesSweep();
    const where = findManyMock.mock.calls[0]![0].where;
    expect(where.refreshJobs).toEqual({
      none: {
        kind: 'branches',
        status: 'failed',
        lastError: { startsWith: 'not_found:' },
      },
    });
  });

  it('releases sweep filter does NOT exclude repos whose failed releases job is NOT a 404', async () => {
    // Negative-cache must be tightly scoped: a `failed` job with a
    // non-`not_found:` message (e.g. transient 5xx that exhausted
    // attempts) should still allow re-enqueue so the sweep can
    // recover. The where refreshJobs.none clause only filters on
    // status='failed' + lastError startsWith 'not_found:'.
    findManyMock.mockResolvedValue([{ id: 1n }]);
    envState.values = { SCHEDULER_RELEASES_SWEEP_HOURS: 24 };
    await releasesSweep();
    const where = findManyMock.mock.calls[0]![0].where;
    // Only ONE refreshJobs.none clause — it does not match all
    // failed jobs, just the negative-cache ones.
    expect(where.refreshJobs).toBeDefined();
    expect(where.refreshJobs.none.kind).toBe('releases');
    expect(where.refreshJobs.none.status).toBe('failed');
    expect(where.refreshJobs.none.lastError).toEqual({
      startsWith: 'not_found:',
    });
  });
});