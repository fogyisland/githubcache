import type { RefreshJob } from '@prisma/client';
import { prisma } from '@/lib/db/client';

const LOCK_DURATION_MS = 5 * 60_000; // 5 minutes — matches M5.4's expected refresh duration

/**
 * A row is "lease-free" (orphanable) when it holds NO live lease:
 *   locked_until IS NULL  → never leased, or the lease was cleared
 *   locked_until < now    → the lease expired (worker died mid-flight)
 *
 * M42 — `in_progress` rows with no live lease are orphaned work and MUST be
 * reclaimable. Before this fix `claimBatch()` only ever selected
 * `status = 'pending'`, so any job that was claimed and then lost (process
 * kill, deploy, OOM) stayed `in_progress` FOREVER: the lease column was
 * written but never read. Production showed 770 rows stuck in `in_progress`
 * that the scheduler could never drain.
 *
 * The lease is now what decides ownership, not the status column alone:
 *   - a live lease  → another worker owns it, don't touch it
 *   - no live lease → nobody owns it, safe to (re)claim
 */

/**
 * Claims up to `batchSize` refresh jobs in priority order.
 *
 * Selection criteria:
 * - status = 'pending' AND scheduled_for <= now        (fresh work)
 * - status = 'in_progress' AND no live lease            (orphaned work — M42)
 * - AND locked_until IS NULL OR locked_until < now      (no live lease)
 *
 * Uses `FOR UPDATE` to acquire row locks within the transaction.
 *
 * NOTE — MySQL 5.7 workaround:
 * The design spec mandates `FOR UPDATE SKIP LOCKED` (MySQL 8.0+ only). Live DB
 * is MySQL 5.7.44 which doesn't support SKIP LOCKED. Since M5's design is a
 * single in-process worker (per M5.5's startScheduler), concurrent workers
 * are not a concern — `FOR UPDATE` (no SKIP LOCKED) is safe for the single-
 * worker case. When MySQL is upgraded to 8.0+ (or multi-worker scaling is
 * needed), re-introduce `SKIP LOCKED` here.
 *
 * NOTE — Time comparison:
 * `DATETIME` columns round-trip as UTC correctly (tz-agnostic storage),
 * but the server's session tz is Beijing, so `NOW()` returns local wall-
 * clock 8h ahead of stored UTC values. Use `UTC_TIMESTAMP(6)` for all
 * current-time comparisons. Precision 6 because bare `UTC_TIMESTAMP()`
 * truncates to seconds (would miss jobs scheduled at `new Date()` within
 * the same second).
 *
 * Each claimed job is marked:
 * - status: 'in_progress'
 * - lockedUntil: now + LOCK_DURATION_MS
 * - attempts: incremented
 *
 * Returns the claimed jobs (without joining Repository — callers look up the
 * Repository by owner/name via findRepoByCanonical).
 */export async function claimBatch(batchSize: number): Promise<RefreshJob[]> {
  return prisma.$transaction(async (tx) => {
    // M31.1 — drop `repository_id` from the SELECT list. M31 made
    // repository_id nullable (and dropped the FK to repositories), so
    // the value is no longer authoritative for scheduler dispatch —
    // refresh-one.ts looks the row up by owner/name instead. The
    // column itself is kept on the table for legacy compatibility
    // (audit / back-office consumers may still reference it), but
    // the claim path doesn't need it. Trimming the projection saves
    // a small amount of wire traffic and makes the SELECT's intent
    // explicit: "give me the ids I'm about to lock".
    const rows = await tx.$queryRaw<Array<{ id: bigint }>>`
      SELECT id FROM refresh_jobs
      WHERE (locked_until IS NULL OR locked_until < UTC_TIMESTAMP(6))
        AND (
              (status = 'pending' AND scheduled_for <= UTC_TIMESTAMP(6))
           OR status = 'in_progress'
        )
      ORDER BY priority ASC, scheduled_for ASC
      LIMIT ${batchSize}
      FOR UPDATE
    `;

    const ids = rows.map((r) => r.id);
    if (ids.length === 0) return [];

    await tx.refreshJob.updateMany({
      where: { id: { in: ids } },
      data: {
        status: 'in_progress',
        lockedUntil: new Date(Date.now() + LOCK_DURATION_MS),
        attempts: { increment: 1 },
      },
    });

    return tx.refreshJob.findMany({
      where: { id: { in: ids } },
      orderBy: [{ priority: 'asc' }, { scheduledFor: 'asc' }],
    });
  });
}

/**
 * M42 — boot-time recovery of orphaned `in_progress` jobs.
 *
 * When the process restarts, every `in_progress` row left behind by the
 * previous process is an orphan: the worker that owned it is gone, and
 * without this the row would sit in `in_progress` forever (the old
 * `claimBatch()` only ever selected `status = 'pending'`).
 *
 * Rows whose lease is still live are left untouched — another instance may
 * genuinely own them (e.g. two processes against the same DB). Rows with
 * no live lease are reset to `pending` with `scheduled_for = now` so the
 * scheduler picks them up on the next tick.
 *
 * `attempts` is deliberately NOT reset: a job that keeps killing the worker
 * should still hit refresh-one's `attempts >= 5` escalation and go terminal.
 *
 * Returns the number of recovered rows.
 */
export async function recoverOrphanedInProgressJobs(): Promise<number> {
  const now = new Date();
  const result = await prisma.refreshJob.updateMany({
    where: {
      status: 'in_progress',
      OR: [{ lockedUntil: null }, { lockedUntil: { lt: now } }],
    },
    data: {
      status: 'pending',
      lockedUntil: null,
      scheduledFor: now,
    },
  });
  return result.count;
}