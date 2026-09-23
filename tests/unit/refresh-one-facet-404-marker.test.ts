import { describe, it, expect, vi, beforeEach } from 'vitest';

// M27.5.b — per-facet 404 MUST write `lastError: 'not_found: 404 ...'`
// marker on the failed refresh_job row, mirroring the core path's
// M32.7.9 contract. Without this marker, the sweepFacet
// `refreshJobs.none` clause (added alongside this test in the same
// fix) cannot detect prior per-facet 404s and the sweep re-enqueues
// the same facet job every cadence window forever.
//
// The pre-fix code wrote raw `lastError: e.message` for the
// /releases and /branches 404 branches — exactly the bug the sweep
// filter was supposed to catch. This regression guard pins the
// marker shape.

// All state referenced from inside `vi.mock(...)` factories must be
// hoisted, since vi.mock hoists the factory to the top before any
// top-level variable initializations run. `vi.hoisted` is the only
// safe place for it.
const setup = vi.hoisted(() => {
  const envValues = {
    LOG_LEVEL: 'info',
    NODE_ENV: 'test',
    // M27_REFRESH_BY_KIND must be truthy for refreshOne to
    // dispatch into the per-facet paths under test.
    M27_REFRESH_BY_KIND: 'true',
    SCHEDULER_BATCH_SIZE: 1,
    SCHEDULER_TICK_MS: 1000,
  } as Record<string, unknown>;

  // prisma surface — methods called from the suite. Critical ones:
  // - refreshJob.update (assert lastError shape)
  // - repository.findUnique / findFirst (return null)
  // - repository.update (must NOT be called on 404)
  const refreshJobUpdateMock = vi.fn();
  const repositoryFindUniqueMock = vi.fn();
  const repositoryUpdateMock = vi.fn();

  // GitHub fetch mocks — forced to throw NotFoundError on call.
  const fetchReleasesOnlyMock = vi.fn();
  const fetchBranchesOnlyMock = vi.fn();

  return {
    envValues,
    refreshJobUpdateMock,
    repositoryFindUniqueMock,
    repositoryUpdateMock,
    fetchReleasesOnlyMock,
    fetchBranchesOnlyMock,
  };
});

vi.mock('@/lib/config/env', () => ({
  get env() {
    return setup.envValues;
  },
}));

vi.mock('@/lib/db/client', () => ({
  get prisma() {
    return {
      refreshJob: { update: setup.refreshJobUpdateMock },
      repository: {
        findUnique: setup.repositoryFindUniqueMock,
        findFirst: setup.repositoryFindUniqueMock,
        update: setup.repositoryUpdateMock,
      },
    };
  },
}));

vi.mock('@/lib/github/client', () => ({
  fetchRepoCore: vi.fn(),
  fetchReleasesOnly: setup.fetchReleasesOnlyMock,
  fetchBranchesOnly: setup.fetchBranchesOnlyMock,
}));

// Cache writers — unreachable on the 404 path, stub defensively.
vi.mock('@/lib/cache', () => ({
  storeRepoMetadata: vi.fn(),
  storeRepoReleases: vi.fn(),
  storeRepoBranches: vi.fn(),
}));

// Audit writer — 404 path writes an audit row asynchronously.
vi.mock('@/lib/audit/writer', () => ({
  writeAudit: vi.fn(),
}));

// request-log instrumentation (core path only — stub anyway).
vi.mock('@/lib/db/request-log', () => ({
  recordRequest: vi.fn(),
  classifyError: vi.fn(),
}));

// Safe to import now — all factories are hoisted with their state.
import { refreshOne } from '@/lib/jobs/refresh-one';
import { NotFoundError } from '@/lib/errors';
import type { RefreshJob } from '@prisma/client';

function makeJob(kind: 'releases' | 'branches'): RefreshJob {
  return {
    id: 1n,
    owner: 'foo',
    name: 'bar',
    kind,
    priority: 99,
    status: 'pending',
    scheduledFor: new Date(),
    attempts: 0,
    lockedUntil: null,
    repositoryId: null,
    lastError: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  };
}

describe('M27.5.b per-facet refresh — 404 writes negative-cache marker', () => {
  beforeEach(() => {
    setup.refreshJobUpdateMock.mockReset();
    setup.refreshJobUpdateMock.mockResolvedValue({});
    setup.repositoryFindUniqueMock.mockReset();
    setup.repositoryFindUniqueMock.mockResolvedValue(null);
    setup.repositoryUpdateMock.mockReset();
    setup.fetchReleasesOnlyMock.mockReset();
    setup.fetchBranchesOnlyMock.mockReset();
  });

  it('releases 404 writes lastError starting with "not_found: 404 "', async () => {
    setup.fetchReleasesOnlyMock.mockRejectedValue(
      new NotFoundError('Not Found: GET /repos/foo/bar/releases'),
    );
    const job = makeJob('releases');
    const result = await refreshOne(job);
    expect(result.status).toBe('failed');
    expect(setup.refreshJobUpdateMock).toHaveBeenCalledTimes(1);
    const data = setup.refreshJobUpdateMock.mock.calls[0]![0].data;
    expect(data.status).toBe('failed');
    expect(data.lastError).toMatch(/^not_found: 404 /);
    expect(data.lastError).toContain('Not Found: GET /repos/foo/bar/releases');
  });

  it('branches 404 writes lastError starting with "not_found: 404 "', async () => {
    setup.fetchBranchesOnlyMock.mockRejectedValue(
      new NotFoundError('Not Found: GET /repos/foo/bar/branches'),
    );
    const job = makeJob('branches');
    const result = await refreshOne(job);
    expect(result.status).toBe('failed');
    expect(setup.refreshJobUpdateMock).toHaveBeenCalledTimes(1);
    const data = setup.refreshJobUpdateMock.mock.calls[0]![0].data;
    expect(data.status).toBe('failed');
    expect(data.lastError).toMatch(/^not_found: 404 /);
    expect(data.lastError).toContain('Not Found: GET /repos/foo/bar/branches');
  });

  it('releases 404 does NOT update the repositories row (facet-only terminal)', async () => {
    setup.fetchReleasesOnlyMock.mockRejectedValue(
      new NotFoundError('releases not found'),
    );
    const job = makeJob('releases');
    await refreshOne(job);
    expect(setup.repositoryUpdateMock).not.toHaveBeenCalled();
  });
});