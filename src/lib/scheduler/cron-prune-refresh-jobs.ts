import { prisma } from '@/lib/db/client';
import { logger } from '@/lib/logger';

/**
 * M39 perf — prune terminal-state rows from refresh_jobs.
 *
 * refresh_jobs grows one row per fetch attempt (M31 queue-on-miss
 * enqueues for every cache miss). `done` rows are pure history — the
 * aging policy reads only the LAST 2 done rows per repo (see
 * refresh-one.ts refreshCount) — and `failed` rows older than the
 * window have already surfaced in /admin/refresh-jobs and the
 * ingestion report. Both are safe to drop after retention.
 *
 * Retention: 7 days for `done`, 14 days for `failed` (a failed row is
 * diagnostic gold; give operators a bit longer to notice it). `pending`
 * / `in_progress` rows are NEVER touched — they are live work.
 *
 * Mirrors cron-prune-events.ts: called on a setInterval, self-schedules
 * via a UTC window (00:25..00:29 — after both other prunes so they
 * don't fight for the same DB connection). Idempotent.
 */
const DONE_RETENTION_DAYS = 7;
const FAILED_RETENTION_DAYS = 14;

export async function runPruneRefreshJobsTick(now: Date = new Date()): Promise<void> {
  // Skip unless we're in the 00:25..00:29 UTC window.
  if (!(now.getUTCHours() === 0 && now.getUTCMinutes() >= 25 && now.getUTCMinutes() < 30)) {
    return;
  }

  const doneCutoff = new Date(now.getTime() - DONE_RETENTION_DAYS * 24 * 60 * 60 * 1000);
  const doneDeleted = await prisma.$executeRaw`
    DELETE FROM refresh_jobs
    WHERE status = 'done' AND scheduled_for < ${doneCutoff}
  `;

  const failedCutoff = new Date(now.getTime() - FAILED_RETENTION_DAYS * 24 * 60 * 60 * 1000);
  const failedDeleted = await prisma.$executeRaw`
    DELETE FROM refresh_jobs
    WHERE status = 'failed' AND updated_at < ${failedCutoff}
  `;

  if (doneDeleted > 0 || failedDeleted > 0) {
    logger.info(
      { doneDeleted, failedDeleted, doneCutoff: doneCutoff.toISOString(), failedCutoff: failedCutoff.toISOString() },
      'refresh_jobs_pruned',
    );
  }
}
