import { describe, it, expect, beforeEach, afterEach, afterAll } from 'vitest';
import { prisma } from '@/lib/db/client';
import { recoverOrphanedInProgressJobs } from '@/lib/scheduler/lease';
import type { RefreshJob, Repository } from '@prisma/client';

/**
 * M42 — boot-time recovery of orphaned `in_progress` refresh jobs.
 *
 * A deploy / crash / OOM kill leaves the in-flight rows in `in_progress`.
 * Because the claim path used to select `status = 'pending'` only, those
 * rows were never picked up again — production showed 770 rows stuck in
 * `in_progress` that the scheduler could not drain.
 *
 * `recoverOrphanedInProgressJobs()` runs once at scheduler start and
 * resets every `in_progress` row that holds no live lease back to
 * `pending`.
 */
const TEST_OWNER = 'orphan-recovery-test';

describe('recoverOrphanedInProgressJobs', () => {
  let repo: Repository;

  beforeEach(async () => {
    await prisma.refreshJob.deleteMany({ where: { owner: TEST_OWNER } });
    await prisma.repository.deleteMany({ where: { owner: TEST_OWNER } });
    repo = await prisma.repository.create({
      data: {
        owner: TEST_OWNER,
        name: 'orphan-repo',
        node: { id: 88_888_888 },
        fetchStatus: 'ok',
      },
    });
  });

  afterEach(async () => {
    await prisma.refreshJob.deleteMany({ where: { owner: TEST_OWNER } });
    await prisma.repository.deleteMany({ where: { owner: TEST_OWNER } });
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  async function makeJob(overrides: Partial<RefreshJob> = {}): Promise<RefreshJob> {
    return prisma.refreshJob.create({
      data: {
        owner: TEST_OWNER,
        name: repo.name,
        repositoryId: repo.id,
        priority: 50,
        scheduledFor: new Date(Date.now() - 60_000),
        status: 'in_progress',
        attempts: 1,
        ...overrides,
      },
    });
  }

  it('resets orphaned in_progress rows (stale lease) back to pending', async () => {
    const job = await makeJob({ lockedUntil: new Date(Date.now() - 60_000) });

    const recovered = await recoverOrphanedInProgressJobs();

    expect(recovered).toBeGreaterThanOrEqual(1);
    const updated = await prisma.refreshJob.findUnique({ where: { id: job.id } });
    expect(updated?.status).toBe('pending');
    expect(updated?.lockedUntil).toBeNull();
    // Scheduled immediately so the next tick picks it up.
    expect(updated?.scheduledFor!.getTime()).toBeLessThanOrEqual(Date.now() + 1000);
  });

  it('resets orphaned in_progress rows that carry no lease', async () => {
    const job = await makeJob({ lockedUntil: null });

    await recoverOrphanedInProgressJobs();

    const updated = await prisma.refreshJob.findUnique({ where: { id: job.id } });
    expect(updated?.status).toBe('pending');
  });

  it('leaves in_progress rows with a live lease untouched', async () => {
    // Another instance may genuinely own this job — do not steal it.
    const job = await makeJob({ lockedUntil: new Date(Date.now() + 4 * 60_000) });

    await recoverOrphanedInProgressJobs();

    const updated = await prisma.refreshJob.findUnique({ where: { id: job.id } });
    expect(updated?.status).toBe('in_progress');
    expect(updated?.lockedUntil).not.toBeNull();
  });

  it('never touches pending / done / failed rows', async () => {
    const pending = await makeJob({ status: 'pending', lockedUntil: null });
    const done = await makeJob({ status: 'done', lockedUntil: null });
    const failed = await makeJob({ status: 'failed', lockedUntil: null });

    await recoverOrphanedInProgressJobs();

    const rows = await prisma.refreshJob.findMany({
      where: { id: { in: [pending.id, done.id, failed.id] } },
      orderBy: { id: 'asc' },
    });
    expect(rows.map((r) => r.status)).toEqual(['pending', 'done', 'failed']);
  });

  it('keeps the attempt counter so repeated crashes still escalate', async () => {
    const job = await makeJob({ attempts: 4, lockedUntil: null });

    await recoverOrphanedInProgressJobs();

    const updated = await prisma.refreshJob.findUnique({ where: { id: job.id } });
    expect(updated?.attempts).toBe(4);
  });
});
