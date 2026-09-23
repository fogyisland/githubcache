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
// `e.message` instead — this regression guard pins the negative-cache
// contract on the rewritten sweep.
//
// M38.x — the negative-cache is implemented via two queries (not the
// original `where.refreshJobs: { none: ... }` relation filter — that
// shape throws PrismaClientValidationError at runtime because
// RefreshJob.repositoryId has no @relation declaration in
// schema.prisma). Step 1: repository.findMany by facet staleness.
// Step 2: refreshJob.findMany scoped to candidate repoIds + kind=facet
// + status='failed' + lastError startsWith 'not_found:'. Step 3: drop
// poisoned repos from the createMany batch.

const envState = vi.hoisted(() => ({
  values: { LOG_LEVEL: 'info', NODE_ENV: 'test' } as Record<string, unknown>,
}));

vi.mock('@/lib/config/env', () => ({
  get env() {
    return envState.values;
  },
}));

const repoFindManyMock = vi.fn();
const refreshJobFindManyMock = vi.fn();
const createManyMock = vi.fn();
vi.mock('@/lib/db/client', () => ({
  get prisma() {
    return {
      repository: { findMany: repoFindManyMock },
      refreshJob: {
        findMany: refreshJobFindManyMock,
        createMany: createManyMock,
      },
    };
  },
}));

import { coreSweep, releasesSweep, branchesSweep } from '@/lib/scheduler/sweep';

describe('M27.5.b per-facet sweep — facet-level negative-cache filter', () => {
  beforeEach(() => {
    repoFindManyMock.mockReset();
    refreshJobFindManyMock.mockReset();
    createManyMock.mockReset();
    // Mirror real Prisma: count reflects input row count.
    createManyMock.mockImplementation(
      (args: { data: unknown[] }) => Promise.resolve({ count: args.data.length }),
    );
    repoFindManyMock.mockResolvedValue([]);
    refreshJobFindManyMock.mockResolvedValue([]);
    envState.values = {};
  });

  it('coreSweep filters out repos whose prior core refresh_job has status=failed + lastError startsWith not_found:', async () => {
    // Three candidate repos; one has a poison core job. The poison
    // repo must be excluded from the createMany batch.
    repoFindManyMock.mockResolvedValue([
      { id: 1n, owner: 'a', name: 'one' },
      { id: 2n, owner: 'b', name: 'two' },
      { id: 3n, owner: 'c', name: 'three' },
    ]);
    refreshJobFindManyMock.mockResolvedValue([
      { repositoryId: 2n },
    ]);
    envState.values = { SCHEDULER_CORE_SWEEP_HOURS: 168 };
    const result = await coreSweep();
    // First call: repo findMany — pure timestamp filter, no refreshJobs clause.
    const repoWhere = repoFindManyMock.mock.calls[0]![0].where;
    expect(repoWhere.refreshJobs).toBeUndefined();
    // Second call: refreshJob findMany scoped to the candidate repoIds
    // + kind=core + status=failed + lastError startsWith 'not_found:'.
    expect(refreshJobFindManyMock).toHaveBeenCalledTimes(1);
    const poisonWhere = refreshJobFindManyMock.mock.calls[0]![0].where;
    expect(poisonWhere.repositoryId).toEqual({ in: [1n, 2n, 3n] });
    expect(poisonWhere.kind).toBe('core');
    expect(poisonWhere.status).toBe('failed');
    expect(poisonWhere.lastError).toEqual({ startsWith: 'not_found:' });
    // createMany must NOT include the poison repo (id=2).
    const createdData = createManyMock.mock.calls[0]![0].data;
    const createdIds = createdData.map((d: { repositoryId: bigint }) => d.repositoryId);
    expect(createdIds).not.toContain(2n);
    expect(createdIds).toContain(1n);
    expect(createdIds).toContain(3n);
    expect(result.jobsCreated).toBe(2);
  });

  it('releasesSweep poison filter is scoped to kind=releases (a core 404 does NOT block releases sweep)', async () => {
    repoFindManyMock.mockResolvedValue([{ id: 1n, owner: 'a', name: 'one' }]);
    // The poison lookup returns nothing because the only row in the
    // mock is a /core 404 (wrong kind), so the releases sweep must
    // proceed.
    refreshJobFindManyMock.mockResolvedValue([]);
    envState.values = { SCHEDULER_RELEASES_SWEEP_HOURS: 24 };
    const result = await releasesSweep();
    const poisonWhere = refreshJobFindManyMock.mock.calls[0]![0].where;
    expect(poisonWhere.kind).toBe('releases');
    expect(poisonWhere.repositoryId).toEqual({ in: [1n] });
    expect(result.jobsCreated).toBe(1);
  });

  it('branchesSweep poison filter is scoped to kind=branches', async () => {
    repoFindManyMock.mockResolvedValue([{ id: 1n, owner: 'a', name: 'one' }]);
    refreshJobFindManyMock.mockResolvedValue([]);
    envState.values = { SCHEDULER_BRANCHES_SWEEP_HOURS: 24 };
    await branchesSweep();
    const poisonWhere = refreshJobFindManyMock.mock.calls[0]![0].where;
    expect(poisonWhere.kind).toBe('branches');
    expect(poisonWhere.repositoryId).toEqual({ in: [1n] });
  });

  it('non-not_found failed refresh_jobs do NOT block the sweep (tightly scoped negative-cache)', async () => {
    // Negative-cache must be tightly scoped: a `failed` job with a
    // non-`not_found:` message (e.g. transient 5xx that exhausted
    // attempts) should still allow re-enqueue so the sweep can
    // recover. The poison where filter ONLY matches lastError
    // startsWith 'not_found:' — a generic failure doesn't match.
    repoFindManyMock.mockResolvedValue([{ id: 1n, owner: 'a', name: 'one' }]);
    refreshJobFindManyMock.mockResolvedValue([]);
    envState.values = { SCHEDULER_RELEASES_SWEEP_HOURS: 24 };
    const result = await releasesSweep();
    expect(result.jobsCreated).toBe(1);
    // Sanity-check: the poison filter itself is the right shape.
    const poisonWhere = refreshJobFindManyMock.mock.calls[0]![0].where;
    expect(poisonWhere.lastError).toEqual({ startsWith: 'not_found:' });
  });
});