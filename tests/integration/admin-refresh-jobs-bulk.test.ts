import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { GET as getCsrf } from '@/app/api/admin/auth/csrf/route';
import { POST as postLogin } from '@/app/api/admin/auth/login/route';
import { POST as postBulk } from '@/app/api/admin/refresh-jobs/bulk/route';
import { hashPassword } from '@/lib/auth/password';
import { prisma } from '@/lib/db/client';

/**
 * POST /api/admin/refresh-jobs/bulk — cancel-not-found action.
 *
 * Regression guard for MySQL: the original implementation used Prisma's
 * `mode: 'insensitive'` filter (PostgreSQL/MongoDB only). Against the
 * production MySQL datasource Prisma threw a validation error at runtime,
 * so the admin "cancel non-existent repo jobs" button always returned
 * 500 `bulk action failed` and the pending rows stayed in the queue.
 */

const TEST_EMAIL_PREFIX = 'bulk-nf-';
const ADMIN_EMAIL = `${TEST_EMAIL_PREFIX}admin-${Date.now()}@example.test`;
const ADMIN_PASSWORD = 'bulk-nf-password';
const OWNER = `${TEST_EMAIL_PREFIX}owner`;

let adminUserId: bigint;
let csrfCookie = '';
let csrfToken = '';
let sessionCookie = '';

async function login(
  email: string,
  password: string,
): Promise<{ sid: string; csrf: string }> {
  const csrfRes = await getCsrf();
  const csrfBody = (await csrfRes.json()) as { csrfToken: string };
  const freshToken = csrfBody.csrfToken;
  const freshCsrfCookie = (csrfRes.headers.get('Set-Cookie') ?? '').split(';')[0] ?? '';

  const loginRes = await postLogin(
    new Request('http://x/api/admin/auth/login', {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: freshCsrfCookie,
        'x-csrf-token': freshToken,
      },
      body: JSON.stringify({ email, password, csrf: freshToken }),
    }),
  );
  expect(loginRes.status).toBe(200);

  const allCookies = loginRes.headers.getSetCookie?.() ?? [];
  const sessionLine = allCookies.find((c) => c.startsWith('ghc_admin_sid='));
  const csrfLine = allCookies.find((c) => c.startsWith('ghc_csrf='));
  const sid = sessionLine?.split(';')[0] ?? '';
  let csrf = freshToken;
  if (csrfLine !== undefined) {
    csrf = csrfLine.split(';')[0] ?? csrf;
    csrf = csrf.slice('ghc_csrf='.length);
  }
  return { sid, csrf };
}

function adminHeaders(): Record<string, string> {
  return {
    cookie: `${csrfCookie}; ${sessionCookie}`,
    'x-csrf-token': csrfToken,
  };
}

beforeAll(async () => {
  const admin = await prisma.user.create({
    data: {
      email: ADMIN_EMAIL,
      role: 'admin',
      status: 0,
      passwordHash: await hashPassword(ADMIN_PASSWORD),
    },
  });
  adminUserId = admin.id;

  const session = await login(ADMIN_EMAIL, ADMIN_PASSWORD);
  sessionCookie = session.sid;
  csrfCookie = `ghc_csrf=${session.csrf}`;
  csrfToken = session.csrf;
}, 30_000);

afterAll(async () => {
  await prisma.refreshJob.deleteMany({ where: { owner: OWNER } });
  await prisma.auditLog.deleteMany({ where: { actorUserId: adminUserId } });
  await prisma.session.deleteMany({ where: { userId: adminUserId } });
  await prisma.user.deleteMany({ where: { id: adminUserId } });
});

describe('POST /api/admin/refresh-jobs/bulk — cancel-not-found', () => {
  it('cancels pending not-found jobs on MySQL without a 500', async () => {
    await prisma.refreshJob.deleteMany({ where: { owner: OWNER } });

    const legacy = await prisma.refreshJob.create({
      data: {
        owner: OWNER,
        name: 'legacy-not-found',
        status: 'pending',
        lastError: `Repo ${OWNER}/legacy-not-found Not Found`,
        scheduledFor: new Date(),
      },
    });
    const marker = await prisma.refreshJob.create({
      data: {
        owner: OWNER,
        name: 'marker',
        status: 'pending',
        lastError: `not_found: 404 Repo ${OWNER}/marker not found`,
        scheduledFor: new Date(),
      },
    });
    const unrelated = await prisma.refreshJob.create({
      data: {
        owner: OWNER,
        name: 'unrelated',
        status: 'pending',
        lastError: 'timeout talking to github',
        scheduledFor: new Date(),
      },
    });
    const fresh = await prisma.refreshJob.create({
      data: {
        owner: OWNER,
        name: 'fresh',
        status: 'pending',
        lastError: null,
        scheduledFor: new Date(),
      },
    });

    const res = await postBulk(
      new Request('http://x/api/admin/refresh-jobs/bulk', {
        method: 'POST',
        headers: { ...adminHeaders(), 'content-type': 'application/json' },
        body: JSON.stringify({ action: 'cancel-not-found', csrf: csrfToken }),
      }),
    );
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok: boolean; count: number };
    expect(body.ok).toBe(true);
    expect(body.count).toBe(2);

    const rows = await prisma.refreshJob.findMany({
      where: { id: { in: [legacy.id, marker.id, unrelated.id, fresh.id] } },
    });
    const byId = new Map(rows.map((r) => [r.id.toString(), r]));

    const legacyRow = byId.get(legacy.id.toString());
    expect(legacyRow?.status).toBe('failed');
    expect(legacyRow?.lastError?.startsWith('not_found:')).toBe(true);

    const markerRow = byId.get(marker.id.toString());
    expect(markerRow?.status).toBe('failed');
    expect(markerRow?.lastError?.startsWith('not_found:')).toBe(true);

    expect(byId.get(unrelated.id.toString())?.status).toBe('pending');
    expect(byId.get(fresh.id.toString())?.status).toBe('pending');
  });
});
