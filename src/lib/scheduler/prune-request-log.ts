import { prisma } from '@/lib/db/client';
import { logger } from '@/lib/logger';

/**
 * M35 — 7-day retention for request_log error rows.
 *
 * Spec rationale: success rows are not used by the ingestion-report
 * aggregations and may be needed by other features (audit trail,
 * trend analysis). Keeping cleanup scoped to error rows preserves
 * that data while still bounding the column growth from per-failure
 * instrumentation.
 *
 * M39 perf — success rows now ALSO get bounded retention (30 days,
 * independent of `retentionDays`): request_log grows one row per
 * /api/query + per refresh call, and the refresh-one hot-bump probe
 * queries it by (repoRequested, createdAt). Without a success-row
 * prune the table grows unboundedly on a busy deployment.
 *
 * Idempotent — running twice in the same window is a no-op the second
 * time (the WHERE clause matches nothing).
 *
 * Returns the number of rows deleted so the cron wrapper can log it.
 */
const SUCCESS_ROW_RETENTION_DAYS = 30;

export async function pruneRequestLog(retentionDays: number): Promise<{ deletedCount: number }> {
  const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60_000);
  const result = await prisma.requestLog.deleteMany({
    where: {
      errorKind: { not: null },
      createdAt: { lt: cutoff },
    },
  });
  if (result.count > 0) {
    logger.info(
      { deleted: result.count, cutoff: cutoff.toISOString(), retentionDays },
      'request_log_pruned',
    );
  }
  // M39 — success rows (errorKind IS NULL) older than 30 days.
  const successCutoff = new Date(
    Date.now() - SUCCESS_ROW_RETENTION_DAYS * 24 * 60 * 60_000,
  );
  const successResult = await prisma.requestLog.deleteMany({
    where: {
      errorKind: null,
      createdAt: { lt: successCutoff },
    },
  });
  if (successResult.count > 0) {
    logger.info(
      { deleted: successResult.count, cutoff: successCutoff.toISOString() },
      'request_log_success_rows_pruned',
    );
  }
  return { deletedCount: result.count + successResult.count };
}