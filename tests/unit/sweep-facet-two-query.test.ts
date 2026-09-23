import { describe, it, expect, vi, beforeEach } from 'vitest';

// M27.5.b + M38.x.1 — sweepFacet must avoid Prisma's `refreshJobs`
// relation filter. Reason: `RefreshJob.repositoryId` is a bare BigInt?
// in schema.prisma with no @@relation declared on either side, so
// `prisma.repository.findMany({ where: { refreshJobs: { none: ... } } })`
// raises PrismaClientValidationError at runtime. The original schema
// pre-dates M31 which made repositoryId nullable; the relation was
// never re-declared. Schema is frozen at 1.0, so we cannot add
// `Repository.refreshJobs RefreshJob[]` + `RefreshJob.repository
// Repository? @relation(...)` without an ALTER TABLE migration that
// introduces a real FK constraint. Sweep rewrite: two-query
// approach — findMany repos by facet staleness, then findMany
// refreshJob rows matching the not_found marker, then filter the
// repo list down to those without a poison row. This test pins
// the new shape so future schema changes don't reintroduce the
// runtime crash.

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

describe('sweepFacet — two-query facet negative-cache (M27.5.b + M38.x.1)', () => {
  beforeEach(() => {
    repoFindManyMock.mockReset();
    refreshJobFindManyMock.mockReset();
    createManyMock.mockReset();
    // Default createMany returns count = input size (mimics Prisma's
    // real semantics: `result.count` is the number of rows that
    // matched the insert). Individual tests may override this.
    createManyMock.mockImplementation(
      (args: { data: unknown[] }) => Promise.resolve({ count: args.data.length }),
    );
    // Default: no candidate repos, no poison rows — sweep is a no-op.
    repoFindManyMock.mockResolvedValue([]);
    refreshJobFindManyMock.mockResolvedValue([]);
    envState.values = {};
  });

  it('coreSweep finds candidates by fetchStatus=ok + stale lastFetchedAt (no refreshJobs relation filter)', async () => {
    envState.values = { SCHEDULER_CORE_SWEEP_HOURS: 168 };
    await coreSweep();
    const where = repoFindManyMock.mock.calls[0]![0].where;
    expect(where).toEqual({ fetchStatus: 'ok', lastFetchedAt: expect.any(Object) });
    expect(where.refreshJobs).toBeUndefined();
  });

  it('releasesSweep finds candidates by fetchStatus=ok + stale releasesFetchedAt (no refreshJobs relation filter)', async () => {
    envState.values = { SCHEDULER_RELEASES_SWEEP_HOURS: 24 };
    await releasesSweep();
    const where = repoFindManyMock.mock.calls[0]![0].where;
    expect(where).toEqual({ fetchStatus: 'ok', releasesFetchedAt: expect.any(Object) });
    expect(where.refreshJobs).toBeUndefined();
  });

  it('branchesSweep finds candidates by fetchStatus=ok + stale branchesFetchedAt (no refreshJobs relation filter)', async () => {
    envState.values = { SCHEDULER_BRANCH_SWEEP_HOURS: 24 };
    await branchesSweep();
    const where = repoFindManyMock.mock.calls[0]![0].where;
    expect(where).toEqual({ fetchStatus: 'ok', branchesFetchedAt: expect.any(Object) });
    expect(where.refreshJobs).toBeUndefined();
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
      { repositoryId: 2n, kind: 'core', status: 'failed', lastError: 'not_found: 404 Not Found' },
    ]);
    envState.values = { SCHEDULER_CORE_SWEEP_HOURS: 168 };
    const result = await coreSweep();
    // reposFound = total candidates from findMany (3); jobsCreated = 3 - 1
    // poison repo = 2.
    expect(result.reposFound).toBe(3);
    expect(result.jobsCreated).toBe(2);
    // The poison lookup must have been scoped to kind='core'.
    expect(refreshJobFindManyMock).toHaveBeenCalledTimes(1);
    const poisonArgs = refreshJobFindManyMock.mock.calls[0]![0];
    expect(poisonArgs.where.repositoryId).toEqual({ in: [1n, 2n, 3n] });
    expect(poisonArgs.where.kind).toBe('core');
    expect(poisonArgs.where.status).toBe('failed');
    expect(poisonArgs.where.lastError).toEqual({ startsWith: 'not_found:' });
    expect(poisonArgs.select).toEqual({ repositoryId: true });
    // createMany must NOT include the poison repo (id=2).
    const createdData = createManyMock.mock.calls[0]![0].data;
    const createdIds = createdData.map((d: { repositoryId: bigint }) => d.repositoryId);
    expect(createdIds).not.toContain(2n);
    expect(createdIds).toContain(1n);
    expect(createdIds).toContain(3n);
  });

  it('releasesSweep poison filter is scoped to kind=releases (a core 404 does NOT block releases sweep)', async () => {
    repoFindManyMock.mockResolvedValue([{ id: 1n, owner: 'a', name: 'one' }]);
    // Mock simulates Prisma's filtered result: poison rows for `core`
    // don't match the releases sweep's `kind=releases` clause, so the
    // server-side `where` filter drops them and the mock returns [].
    refreshJobFindManyMock.mockResolvedValue([]);
    envState.values = { SCHEDULER_RELEASES_SWEEP_HOURS: 24 };
    const result = await releasesSweep();
    expect(result.jobsCreated).toBe(1);
    const poisonArgs = refreshJobFindManyMock.mock.calls[0]![0];
    expect(poisonArgs.where.kind).toBe('releases');
  });

  it('branchesSweep poison filter is scoped to kind=branches', async () => {
    repoFindManyMock.mockResolvedValue([{ id: 1n, owner: 'a', name: 'one' }]);
    refreshJobFindManyMock.mockResolvedValue([]);
    envState.values = { SCHEDULER_BRANCH_SWEEP_HOURS: 24 };
    await branchesSweep();
    const poisonWhere = refreshJobFindManyMock.mock.calls[0]![0].where;
    expect(poisonWhere.kind).toBe('branches');
  });

  it('non-not_found failed refresh_jobs do NOT block the sweep (tightly scoped negative-cache)', async () => {
    repoFindManyMock.mockResolvedValue([{ id: 1n, owner: 'a', name: 'one' }]);
    // Failed job with a generic message (`upstream 502`) — server-side
    // `where.lastError.startsWith 'not_found:'` filter drops it; mock
    // returns []. Sweep must still create a job to allow recovery.
    refreshJobFindManyMock.mockResolvedValue([]);
    envState.values = { SCHEDULER_CORE_SWEEP_HOURS: 168 };
    const result = await coreSweep();
    expect(result.jobsCreated).toBe(1);
  });

  it('returns reposFound=0 + jobsCreated=0 when no candidates', async () => {
    repoFindManyMock.mockResolvedValue([]);
    envState.values = { SCHEDULER_CORE_SWEEP_HOURS: 168 };
    const result = await coreSweep();
    expect(result).toEqual({ reposFound: 0, jobsCreated: 0 });
    expect(refreshJobFindManyMock).not.toHaveBeenCalled();
    expect(createManyMock).not.toHaveBeenCalled();
  });

  it('skips refresh_job lookup entirely when there are no candidates (cheap fast path)', async () => {
    repoFindManyMock.mockResolvedValue([]);
    envState.values = { SCHEDULER_RELEASES_SWEEP_HOURS: 24 };
    await releasesSweep();
    expect(refreshJobFindManyMock).not.toHaveBeenCalled();
  });
});