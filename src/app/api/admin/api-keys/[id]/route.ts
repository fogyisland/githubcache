import { NextResponse } from 'next/server';
import { z } from 'zod';
import { cookiesFromRequest } from '@/lib/auth/cookies-from-request';
import { validateSession } from '@/lib/auth/session';
import { isAdminPanelAllowed } from '@/lib/auth/require-admin';
import { verifyCsrf } from '@/lib/auth/csrf';
import { getApiKeyById, updateApiKeyLimits } from '@/lib/db/api-keys';
import { writeAudit } from '@/lib/audit/writer';
import { apiError } from '@/lib/api/errors';

const PatchBody = z.object({
  rateLimitPerMin: z.number().int().min(1).max(10000),
  dailyQuota: z.number().int().min(1).max(10000000),
  csrf: z.string().min(1),
});

/**
 * PATCH /api/admin/api-keys/[id]
 *
 * Admin OR operator (per spec §9.1). Updates the rate-limit and
 * daily-quota fields on an API key. Audits `change_key_limits` with
 * before/after values.
 *
 * The middleware already enforces CSRF on all non-GET /api/admin/*. This
 * handler does a defense-in-depth check against the body token.
 *
 * Response codes:
 *   200 — { ok: true }
 *   400 — invalid body
 *   403 — not authenticated / invalid CSRF
 *   404 — key not found
 */
export async function PATCH(
  req: Request,
  { params }: { params: { id: string } },
): Promise<Response> {
  // Auth: admin OR operator (per spec §9.1)
  const cookies = cookiesFromRequest(req);
  const user = await validateSession({ headers: req.headers, cookies });
  if (!user || !isAdminPanelAllowed(user)) {
    return apiError('forbidden', 'forbidden', {}, req);
  }

  let id: bigint;
  try {
    id = BigInt(params.id);
  } catch {
    return apiError('bad_request', 'invalid id', {}, req);
  }
  const target = await getApiKeyById(id);
  if (!target) {
    return apiError('not_found', 'not found', {}, req);
  }

  const body = (await req.json().catch(() => null)) as unknown;
  const parsed = PatchBody.safeParse(body);
  if (!parsed.success) {
    return apiError('bad_request', 'invalid body', {}, req);
  }
  if (!verifyCsrf(req, parsed.data.csrf)) {
    return apiError('forbidden', 'invalid csrf', {}, req);
  }

  const before = {
    rateLimitPerMin: target.rateLimitPerMin,
    dailyQuota: target.dailyQuota,
  };

  await updateApiKeyLimits(id, {
    rateLimitPerMin: parsed.data.rateLimitPerMin,
    dailyQuota: parsed.data.dailyQuota,
  });

  const fwd = req.headers.get('x-forwarded-for');
  void writeAudit({
    action: 'change_key_limits',
    targetType: 'api_key',
    targetId: String(id),
    metadata: {
      before,
      after: {
        rateLimitPerMin: parsed.data.rateLimitPerMin,
        dailyQuota: parsed.data.dailyQuota,
      },
    },
    actorUserId: user.id,
    ...(fwd !== null && fwd !== '' ? { ip: fwd } : {}),
  });

  return NextResponse.json({ ok: true });
}