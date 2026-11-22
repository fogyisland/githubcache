import { NextResponse } from 'next/server';
import { cookiesFromRequest } from '@/lib/auth/cookies-from-request';
import { validateSession } from '@/lib/auth/session';
import { verifyCsrf } from '@/lib/auth/csrf';
import { prisma } from '@/lib/db/client';
import { writeAudit } from '@/lib/audit/writer';
import { apiError } from '@/lib/api/errors';
import { logger } from '@/lib/logger';

/**
 * POST /api/admin/refresh-jobs/[id]/clear-negative-cache
 *
 * Admin only. Removes the M32.7.9 negative-cache marker for a refresh job
 * so the next public lookup for that repo re-probes GitHub.
 *
 * ── Why this exists ──────────────────────────────────────────────────
 * A 404/410 from GitHub is cached as a TERMINAL state: the job is set to
 * `status='failed'` with `lastError='not_found: …'`, and
 * `findNotFoundJob()` short-circuits every future lookup so the dead repo
 * is never fetched again. That is correct — but it has no exit. The
 * "retry" action now refuses these rows (M40), and "cancel" refuses any
 * terminal status, so before this route an operator had NO supported way
 * to re-probe a repo that came back (made public again, renamed back,
 * typo fixed). The only path was hand-run SQL.
 *
 * Clearing the marker means deleting the terminal row: `findNotFoundJob`
 * requires `status='failed'` + the `not_found:` prefix, so once the row
 * is gone the next `lookupRepo()` miss enqueues a fresh job. The
 * `repositories` row was already deleted by the 404 path, so nothing
 * else is left behind.
 *
 * Destructive by nature, so the UI asks for confirmation and every clear
 * writes an audit row.
 *
 * Response codes:
 *   200 — { ok: true, jobId }
 *   400 — invalid id
 *   403 — not admin / invalid CSRF
 *   404 — refresh_job not found
 *   409 — job is not negatively cached (missing marker / wrong status)
 */
export async function POST(
  req: Request,
  { params }: { params: { id: string } },
): Promise<Response> {
  const cookies = cookiesFromRequest(req);
  const user = await validateSession({ headers: req.headers, cookies });
  if (!user || user.role !== 'admin') {
    return apiError('forbidden', 'forbidden', {}, req);
  }

  let id: bigint;
  try {
    id = BigInt(params.id);
  } catch {
    return apiError('bad_request', 'invalid id', {}, req);
  }

  const csrfFromHeader = req.headers.get('x-csrf-token');
  let body: unknown = null;
  try {
    body = await req.clone().json();
  } catch {
    body = null;
  }
  const csrfFromBody =
    typeof body === 'object' && body !== null && 'csrf' in body
      ? (body as { csrf?: unknown }).csrf
      : undefined;
  const csrf = csrfFromHeader ?? (typeof csrfFromBody === 'string' ? csrfFromBody : null);
  if (!csrf || !verifyCsrf(req, csrf)) {
    return apiError('forbidden', 'invalid csrf', {}, req);
  }

  const existing = await prisma.refreshJob.findUnique({ where: { id } });
  if (!existing) {
    return apiError('not_found', 'not found', {}, req);
  }
  const isNegativeCached =
    existing.status === 'failed' &&
    typeof existing.lastError === 'string' &&
    existing.lastError.startsWith('not_found:');
  if (!isNegativeCached) {
    return apiError(
      'conflict',
      'job is not negatively cached (no not_found marker in a failed status)',
      {},
      req,
    );
  }

  try {
    // TOCTOU: delete only while the row still matches the marker we
    // observed. If another admin already cleared it (or the scheduler
    // somehow moved it), the conditional delete touches 0 rows → 409.
    const { count } = await prisma.refreshJob.deleteMany({
      where: {
        id,
        status: 'failed',
        lastError: { startsWith: 'not_found:' },
      },
    });

    if (count === 0) {
      return apiError(
        'conflict',
        'job changed under us; nothing cleared',
        {},
        req,
      );
    }

    const fwd = req.headers.get('x-forwarded-for');
    void writeAudit({
      action: 'clear_negative_cache',
      targetType: 'refresh_job',
      targetId: String(id),
      metadata: {
        owner: existing.owner,
        name: existing.name,
        previousError: existing.lastError,
        ...(existing.repositoryId === null
          ? {}
          : { repositoryId: String(existing.repositoryId) }),
      },
      actorUserId: user.id,
      ...(fwd !== null && fwd !== '' ? { ip: fwd } : {}),
    });

    return NextResponse.json({ ok: true, jobId: String(id) });
  } catch (e: unknown) {
    logger.error({ err: e, id: id.toString() }, 'clear negative cache failed');
    return apiError('internal_error', 'clear failed', {}, req);
  }
}
