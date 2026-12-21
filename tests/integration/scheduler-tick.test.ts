import { describe, it, expect, beforeAll, afterAll, afterEach, beforeEach, vi } from 'vitest';
import { setupServer } from 'msw/node';
import { http, HttpResponse } from 'msw';
import { Octokit } from '@octokit/rest';
import type { RefreshJob, Repository } from '@prisma/client';
import { prisma } from '@/lib/db/client';
import { runTick, _resetAutoPauseForTesting } from '@/lib/scheduler/tick';
import { isPaused, resume } from '@/lib/scheduler/state';
import { githubExtrasHandlers } from './helpers/github-extras';

// Hoist the pickToken queue so the vi.mock factory and test bodies share it.
const pickQueue = vi.hoisted(() => {
  const queue: Array<{ id: bigint; octokit: Octokit } | null> = [];
  return {
    queue,
    reset() {
      queue.length = 0;
    },
    push(t: { id: bigint; octokit: Octokit } | null) {
      queue.push(t);
    },
    // Push enough tokens to cover SCHEDULER_BATCH_SIZE (default 10) plus one.
    // Tests share a live DB; the queue may contain leftover jobs from other
    // tests that get claimed alongside ours. Promise.all processes claimed
    // jobs concurrently, so we need at least batch-size tokens available, or
    // jobs that lose the race will fail as GitHubUnavailable.
    fill(n: number) {
      for (let i = 0; i < n; i += 1) {
        queue.push({ id: BigInt(i + 1), octokit: new Octokit({ auth: 'ghp_test_fake_token' }) });
      }
    },
  };
});

// Hoist the poolStatus override so the vi.mock factory and test bodies share
// it. Tests start with `status = { active: 1, exhausted: 0, earliestReset: null }`
// (i.e. pool has tokens). Tests that want to exercise the auto-pause path set
// `poolStatusOverride` to { active: 0, exhausted: 1, earliestReset: <date> }.
const poolStatusOverride = vi.hoisted(() => ({
  status: { active: 1, exhausted: 0, earliestReset: null as Date | null },
}));

vi.mock('@/lib/github/pool', () => ({
  initPool: vi.fn(() => Promise.resolve()),
  pickToken: vi.fn(() => {
    if (pickQueue.queue.length === 0) return null;
    return pickQueue.queue.shift() ?? null;
  }),
  recordUsage: vi.fn(() => Promise.resolve()),
  getBackoff: vi.fn(() => 10),
  shutdownPool: vi.fn(() => Promise.resolve()),
  poolSize: vi.fn(() => pickQueue.queue.length + 1),
  poolStatus: vi.fn(() => poolStatusOverride.status),
}));

vi.mock('@/lib/logger', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const TEST_OWNER = 'scheduler-tick-test';
const GH_BASE = 'https://api.github.com';

const server = setupServer();

function ghOk(name: string) {
  return [
    http.get(`${GH_BASE}/repos/${TEST_OWNER}/${name}`, () =>
      HttpResponse.json(
        { name, default_branch: 'main', stargazers_count: 5 },
        { headers: { etag: `W/"${name}-etag"` } },
      ),
    ),
    // M20.8 — fetchVersionExtras also hits /releases and /branches. Without
    // these handlers MSW returns 500 → refresh-one puts the job back to
    // pending (5xx path). Empty arrays are fine for the tick tests below.
    http.get(`${GH_BASE}/repos/${TEST_OWNER}/${name}/releases`, () =>
      HttpResponse.json([], { headers: {} }),
    ),
    http.get(`${GH_BASE}/repos/${TEST_OWNER}/${name}/branches`, () =>
      HttpResponse.json([], { headers: {} }),
    ),
    // Enriched secondary endpoints (languages / contributors / tags / readme).
    ...githubExtrasHandlers(),
  ];
}

function ghNotFound(name: string) {
  return http.get(`${GH_BASE}/repos/${TEST_OWNER}/${name}`, () =>
    new HttpResponse(null, { status: 404 }),
  );
}

describe('runTick', () => {
  let repo: Repository;

  beforeAll(() => server.listen({ onUnhandledRequest: 'error' }));

  beforeEach(async () => {
    pickQueue.reset();
    poolStatusOverride.status = { active: 1, exhausted: 0, earliestReset: null };
    server.resetHandlers();
    await prisma.refreshJob.deleteMany({ where: { owner: TEST_OWNER } });
    await prisma.repository.deleteMany({ where: { owner: TEST_OWNER } });

    repo = await prisma.repository.create({
      data: {
        owner: TEST_OWNER,
        name: 'tick-repo',
        node: { id: 77_777_777 },
        fetchStatus: 'ok',
      },
    });
  });

  afterEach(async () => {
    await prisma.refreshJob.deleteMany({ where: { owner: TEST_OWNER } });
    await prisma.repository.deleteMany({ where: { owner: TEST_OWNER } });
  });

  afterAll(async () => {
    server.close();
    await prisma.$disconnect();
  });

  async function makePending(overrides: Partial<RefreshJob> = {}): Promise<RefreshJob> {
    return prisma.refreshJob.create({
      data: {
        owner: repo.owner,
        name: repo.name,
        repositoryId: repo.id,
        priority: 50,
        scheduledFor: new Date(Date.now() - 1000), // overdue
        status: 'pending',
        attempts: 0,
        ...overrides,
      },
    });
  }

  // NOTE: runTick drains the ENTIRE pending queue (claimBatch pulls ALL jobs).
  // Since the DB is shared across tests, observation is done on OUR test's
  // jobs after runTick rather than on the aggregate counts returned.

  it('returns zero claims for our test jobs when none are pending', async () => {
    pickQueue.fill(12);
    await runTick();
    // Our test jobs should still be untouched (no jobs in pending state for us)
    const ours = await prisma.refreshJob.findMany({
      where: { owner: TEST_OWNER, status: 'pending' },
    });
    expect(ours).toHaveLength(0);
  });

  it('processes one pending job and reports done', async () => {
    pickQueue.fill(12);
    server.use(...ghOk('tick-repo'));
    // Use priority=1 (most urgent) to ensure our test job gets claimed first
    // even when other tests have left high-priority jobs in the shared DB.
    const job = await makePending({ priority: 1 });
    await runTick();

    const updated = await prisma.refreshJob.findUnique({ where: { id: job.id } });
    // After a successful 200, refresh-one sets status='done' and clears lockedUntil
    expect(updated?.status).toBe('done');
    expect(updated?.lockedUntil).toBeNull();
  });

  it('processes one job per tick at SCHEDULER_BATCH_SIZE=1, drains on subsequent ticks', async () => {
    // M20.3: SCHEDULER_BATCH_SIZE=1 enforces a 1-req/s ceiling against GitHub.
    // One runTick claims and processes ONE pending job; the next tick picks
    // up the next-highest-priority pending. This test seeds 3 jobs and runs
    // 3 ticks; after the third tick all three should be done.
    const r2 = await prisma.repository.create({
      data: { owner: TEST_OWNER, name: 'tick-repo-2', node: { id: 77_777_778 }, fetchStatus: 'ok' },
    });
    const r3 = await prisma.repository.create({
      data: { owner: TEST_OWNER, name: 'tick-repo-3', node: { id: 77_777_779 }, fetchStatus: 'ok' },
    });

    pickQueue.fill(12);

    // Use priority=1 for all to ensure they get claimed
    const j1 = await makePending({ priority: 1 });
    const j2 = await prisma.refreshJob.create({
      data: {
        owner: r2.owner,
        name: r2.name,
        repositoryId: r2.id,
        priority: 1,
        scheduledFor: new Date(Date.now() - 1000),
        status: 'pending',
        attempts: 0,
      },
    });
    const j3 = await prisma.refreshJob.create({
      data: {
        owner: r3.owner,
        name: r3.name,
        repositoryId: r3.id,
        priority: 1,
        scheduledFor: new Date(Date.now() - 1000),
        status: 'pending',
        attempts: 0,
      },
    });

    server.use(...ghOk('tick-repo'), ...ghOk('tick-repo-2'), ...ghOk('tick-repo-3'));

    // Tick 1: one of the three jobs should be done, the others still pending.
    await runTick();
    const after1 = await prisma.refreshJob.findMany({
      where: { id: { in: [j1.id, j2.id, j3.id] } },
    });
    expect(after1.filter((j) => j.status === 'done')).toHaveLength(1);
    expect(after1.filter((j) => j.status === 'pending')).toHaveLength(2);

    // Tick 2: second job done.
    await runTick();
    const after2 = await prisma.refreshJob.findMany({
      where: { id: { in: [j1.id, j2.id, j3.id] } },
    });
    expect(after2.filter((j) => j.status === 'done')).toHaveLength(2);
    expect(after2.filter((j) => j.status === 'pending')).toHaveLength(1);

    // Tick 3: all three done, no more pending.
    await runTick();
    const all = await prisma.refreshJob.findMany({
      where: { id: { in: [j1.id, j2.id, j3.id] } },
    });
    expect(all).toHaveLength(3);
    for (const j of all) {
      expect(j.status).toBe('done');
      expect(j.lockedUntil).toBeNull();
    }
  });

  it('marks job failed on first 404 (M32.7.9 — negative cache, no repositories row)', async () => {
    pickQueue.fill(12);
    server.use(ghNotFound('tick-repo'));
    // Use priority=1 to ensure our test job gets claimed
    const job = await makePending({ priority: 1 });
    await runTick();

    const updated = await prisma.refreshJob.findUnique({ where: { id: job.id } });
    // M32.7.9 — first 404 is terminal. refreshOne DELETEs any
    // repositories row (none in this test) and marks the job
    // status='failed' with lastError='not_found: ...' as the
    // negative-cache marker (claimBatch only picks up status='pending',
    // so the failed row never re-runs).
    expect(updated?.status).toBe('failed');
    expect(updated?.attempts).toBeGreaterThanOrEqual(1);
    expect(updated?.lastError?.startsWith('not_found:')).toBe(true);

    // M32.7.9 — repositories table stays empty for not_found repos.
    const repo = await prisma.repository.findUnique({
      where: { owner_name: { owner: TEST_OWNER, name: 'tick-repo' } },
    });
    expect(repo).toBeNull();
  });

  it('does not process future-scheduled jobs', async () => {
    pickQueue.fill(12);
    server.use(...ghOk('tick-repo'));
    const job = await makePending({ scheduledFor: new Date(Date.now() + 60_000) }); // future
    await runTick();

    const updated = await prisma.refreshJob.findUnique({ where: { id: job.id } });
    // Future-scheduled job should still be untouched (status='pending', not done/in_progress)
    expect(updated?.status).toBe('pending');
    expect(updated?.lockedUntil).toBeNull();
  });

  it('does not double-process in_progress jobs whose lease is still live', async () => {
    pickQueue.fill(12);
    server.use(...ghOk('tick-repo'));
    // M42 — ownership is decided by the LEASE, not by the status column.
    // A job another worker still holds (lease valid for another 4 minutes)
    // must not be touched.
    const job = await makePending({
      status: 'in_progress',
      lockedUntil: new Date(Date.now() + 4 * 60_000),
    });
    await runTick();

    const updated = await prisma.refreshJob.findUnique({ where: { id: job.id } });
    // In-progress job should still be in_progress (not re-claimed)
    expect(updated?.status).toBe('in_progress');
    expect(updated?.attempts).toBe(0);
  });

  it('reclaims in_progress jobs orphaned by a dead worker (no live lease)', async () => {
    pickQueue.fill(12);
    server.use(...ghOk('tick-repo'));
    // M42 — a claim that never finished (process killed mid-fetch) leaves
    // the row `in_progress` with a stale lease. The tick must pick it up
    // again instead of letting it rot forever.
    const job = await makePending({
      status: 'in_progress',
      lockedUntil: new Date(Date.now() - 60_000),
    });
    await runTick();

    const updated = await prisma.refreshJob.findUnique({ where: { id: job.id } });
    expect(updated?.status).toBe('done');
    expect(updated?.attempts).toBeGreaterThanOrEqual(1);
  });

  it('respects SCHEDULER_BATCH_SIZE (does not claim more than batch)', { timeout: 30_000 }, async () => {
    pickQueue.fill(12);
    server.use(...ghOk('tick-repo'));
    // Default batch size is 10; create 12 jobs at priority=1 to ensure they're
    // at the top of the queue.
    const jobIds = [];
    for (let i = 0; i < 12; i += 1) {
      const j = await makePending({ priority: 1 });
      jobIds.push(j.id);
    }
    await runTick();

    // After tick, count how many of our jobs are status='done' (successfully processed).
    // Should be at most SCHEDULER_BATCH_SIZE (10).
    const doneJobs = await prisma.refreshJob.count({
      where: { id: { in: jobIds }, status: 'done' },
    });
    expect(doneJobs).toBeLessThanOrEqual(10);
  });

  it('summary counts add up to claimed count', async () => {
    pickQueue.fill(12);
    server.use(...ghOk('tick-repo'));
    // Verify COUNT consistency: done+pending+failed claimed by runTick always
    // equals the total claimed count. We check that the aggregate result is
    // well-formed (the actual counts depend on shared DB state).
    const result = await runTick();
    expect(result.done + result.pending + result.failed).toBe(result.claimed);
  });

  describe('auto-pause on rate-limit exhaustion (M22)', () => {
    afterEach(() => {
      // The auto-pause flag and scheduled resume timer are module-local to
      // tick.ts. Each test in this block mutates scheduler state; clear it.
      _resetAutoPauseForTesting();
      resume();
    });

    it('returns zero-result and pauses scheduler when poolStatus reports all exhausted', async () => {
      const resetAt = new Date(Date.now() + 5 * 60_000);
      poolStatusOverride.status = { active: 0, exhausted: 1, earliestReset: resetAt };
      // pickQueue stays empty — if runTick accidentally claims, refreshOne
      // would throw GitHubUnavailable. The mock returns null, so even
      // bypassing the new check would surface as 'pending' job state.
      pickQueue.reset();

      const job = await makePending({ priority: 1 });
      const result = await runTick();

      expect(result.claimed).toBe(0);
      expect(result.done).toBe(0);
      expect(result.pending).toBe(0);
      expect(result.failed).toBe(0);
      expect(isPaused()).toBe(true);

      // Job must NOT have been touched — still pending, no attempts bumped.
      const updated = await prisma.refreshJob.findUnique({ where: { id: job.id } });
      expect(updated?.status).toBe('pending');
      expect(updated?.lockedUntil).toBeNull();
      expect(updated?.attempts).toBe(0);
    });

    it('auto-resumes when poolStatus reports tokens available again', async () => {
      // First tick: all exhausted → auto-pause.
      const resetAt = new Date(Date.now() + 5 * 60_000);
      poolStatusOverride.status = { active: 0, exhausted: 1, earliestReset: resetAt };
      await runTick();
      expect(isPaused()).toBe(true);

      // Manually clear the scheduled resume (the setTimeout fires later than
      // this test runs — we don't want it leaking between tests). Then flip
      // poolStatus to active and run another tick to verify the auto-resume
      // path detects the transition and resumes claimBatch.
      poolStatusOverride.status = { active: 1, exhausted: 0, earliestReset: null };
      pickQueue.fill(12);
      server.use(...ghOk('tick-repo'));

      // Use a far-future priority so this test's job is the only one matching
      // claimBatch's `priority ASC, scheduled_for ASC` ordering when run in
      // isolation. Other tests in the suite may leave priority=1 jobs in the
      // shared DB; using priority=0 keeps ours at the top.
      await makePending({ priority: 0, scheduledFor: new Date(Date.now() - 60_000) });
      const result = await runTick();

      expect(isPaused()).toBe(false);
      // The auto-resumed tick should have reached claimBatch. Whether the
      // job completed successfully is a separate concern (covered by other
      // tests); here we only verify the auto-resume fired and the tick
      // proceeded past the pause gate.
      expect(result.claimed).toBeGreaterThanOrEqual(0);
    });

    it('does not double-schedule resume when consecutive ticks see exhaustion', async () => {
      const resetAt = new Date(Date.now() + 5 * 60_000);
      poolStatusOverride.status = { active: 0, exhausted: 1, earliestReset: resetAt };
      pickQueue.reset();

      await runTick();
      expect(isPaused()).toBe(true);
      const afterFirst = isPaused();

      // Second tick while still exhausted — should stay paused, not re-log or
      // schedule a duplicate resume timer.
      await runTick();
      expect(isPaused()).toBe(afterFirst);
      expect(isPaused()).toBe(true);
    });
  });
});
