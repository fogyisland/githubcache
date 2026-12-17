import { NextResponse } from 'next/server';
import { cookiesFromRequest } from '@/lib/auth/cookies-from-request';
import { validateSession } from '@/lib/auth/session';
import { verifyCsrf } from '@/lib/auth/csrf';
import { prisma } from '@/lib/db/client';
import { writeAudit } from '@/lib/audit/writer';
import { apiError } from '@/lib/api/errors';
import { logger } from '@/lib/logger';

/**
 * POST /api/admin/refresh-jobs/bulk
 *
 * Admin only. Body: { action: 'cancel-not-found' | 'retry-in-progress', csrf? }
 * (CSRF may also be sent via the x-csrf-token header, same as the per-job
 * routes).
 *
 *  - cancel-not-found: every `pending` job whose lastError shows GitHub
 *    answered "not found" (404 / 410 / "not_found:" marker) is moved to
 *    terminal `failed` with the `not_found:` negative-cache marker, so the
 *    scheduler stops hitting GitHub for a repo that does not exist.
 *  - retry-in-progress: every `in_progress` job is reset to `pending`,
 *    processed ONE BY ONE in id order (sequential, each its own conditional
 *    update). Negatively-cached (`not_found:`) rows are skipped.
 */

export async function POST(req: Request): Promise<Response> {
  const cookies = cookiesFromRequest(req);
  const user = await validateSession({ headers: req.headers, cookies });
  if (!user || user.role !== 'admin') {
    return apiError('forbidden', 'forbidden', {}, req);
  }

  let body: unknown = null;
  try {
    body = await req.clone().json();
  } catch {
    body = null;
  }
  const b = (typeof body === 'object' && body !== null ? body : {}) as {
    csrf?: unknown;
    action?: unknown;
  };
  const csrf =
    req.headers.get('x-csrf-token') ?? (typeof b.csrf === 'string' ? b.csrf : null);
  if (!csrf || !verifyCsrf(req, csrf)) {
    return apiError('forbidden', 'invalid csrf', {}, req);
  }

  const action = b.action;
  const fwd = req.headers.get('x-forwarded-for');
  const ip = fwd !== null && fwd !== '' ? { ip: fwd } : {};

  try {
    if (action === 'cancel-not-found') {
      // 1.0 schema is MySQL — Prisma's `mode: 'insensitive'` is only
      // supported by PostgreSQL/MongoDB and throws at runtime (the
      // "bulk action failed" 500). Filter in JS instead: pending rows with
      // a non-null lastError are bounded by queue depth and the regex is
      // case-insensitive regardless of column collation.
      const rows = await prisma.refreshJob.findMany({
        where: { status: 'pending', lastError: { not: null } },
        select: { id: true, lastError: true },
      });
      const notFoundRe = /not_found|not found|404|410/i;
      const matched = rows.filter(
        (r): r is { id: bigint; lastError: string } =>
          typeof r.lastError === 'string' && notFoundRe.test(r.lastError),
      );
      let count = 0;
      for (const r of matched) {
        const res = await prisma.refreshJob.updateMany({
          where: { id: r.id, status: 'pending' },
          data: {
            status: 'failed',
            lockedUntil: null,
            lastError: r.lastError.startsWith('not_found:')
              ? r.lastError
              : 'not_found: 404 cancelled by admin (repository does not exist)',
          },
        });
        count += res.count;
      }
      void writeAudit({
        action: 'bulk_cancel_not_found_jobs',
        targetType: 'refresh_job',
        targetId: 'bulk',
        metadata: { count },
        actorUserId: user.id,
        ...ip,
      });
      return NextResponse.json({ ok: true, count, skipped: 0 });
    }

    if (action === 'retry-in-progress') {
      const rows = await prisma.refreshJob.findMany({
        where: { status: 'in_progress' },
        orderBy: { id: 'asc' },
        select: { id: true, lastError: true },
      });
      let count = 0;
      let skipped = 0;
      for (const r of rows) {
        if (r.lastError?.startsWith('not_found:')) {
          skipped += 1;
          continue;
        }
        const res = await prisma.refreshJob.updateMany({
          where: { id: r.id, status: 'in_progress' },
          data: {
            status: 'pending',
            scheduledFor: new Date(),
            lastError: null,
            lockedUntil: null,
          },
        });
        if (res.count === 0) skipped += 1;
        else count += 1;
      }
      void writeAudit({
        action: 'bulk_retry_in_progress_jobs',
        targetType: 'refresh_job',
        targetId: 'bulk',
        metadata: { count, skipped },
        actorUserId: user.id,
        ...ip,
      });
      return NextResponse.json({ ok: true, count, skipped });
    }

    return apiError('bad_request', 'invalid action', {}, req);
  } catch (e: unknown) {
    logger.error({ err: e }, 'bulk refresh_job action failed');
    return apiError('internal_error', 'bulk action failed', {}, req);
  }
}
