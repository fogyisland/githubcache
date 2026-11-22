import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { GET as getCsrf } from '@/app/api/admin/auth/csrf/route';
import { POST as postLogin } from '@/app/api/admin/auth/login/route';
import { POST as postClear } from '@/app/api/admin/refresh-jobs/[id]/clear-negative-cache/route';
import { hashPassword } from '@/lib/auth/password';
import { prisma } from '@/lib/db/client';

/**
 * M40.1 — `clear-negative-cache` is the supported exit from the M32.7.9
 * negative cache.
 *
 * A 404/410 from GitHub marks the refresh job `status='failed'` with a
 * `not_found:` prefix, which `findNotFoundJob()` uses to short-circuit
 * every future lookup. That is terminal by design, but before this route
 * there was no supported way to undo it: "retry" refuses the row (M40)
 * and "cancel" refuses any terminal status, so a repo that came back
 * (made public again, renamed back) could only be re-probed via hand-run
 * SQL. Clearing deletes the terminal row, after which the next
 * `lookupRepo()` miss enqueues a fresh job.
 *
 * These tests pin: the happy path deletes the row, a non-marker failure
 * is refused (the guard is intentionally narrow), a non-failed status is
 * refused, and a clear writes an audit row.
 */

const TEST_PREFIX = 'clear-neg-cache-';
const ADMIN_EMAIL = `${TEST_PREFIX}admin-${Date.now()}@example.test`;
const ADMIN_PASSWORD = 'clear-neg-cache-password';
const OWNER = `${TEST_PREFIX}owner`;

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

function clearRequest(id: string): Request {
  return new Request(`http://x/api/admin/refresh-jobs/${id}/clear-negative-cache`, {
    method: 'POST',
    headers: {
      cookie: `${csrfCookie}; ${sessionCookie}`,
      'x-csrf-token': csrfToken,
    },
  });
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
  // Sessions reference the user (FK) — delete them before the user.
  await prisma.session.deleteMany({ where: { userId: adminUserId } });
  await prisma.refreshJob.deleteMany({ where: { owner: OWNER } });
  await prisma.auditLog.deleteMany({ where: { actorUserId: adminUserId } });
  await prisma.user.deleteMany({ where: { id: adminUserId } });
});

describe('admin refresh-jobs clear-negative-cache (M40.1)', () => {
  it('deletes a negatively cached job and writes an audit row', async () => {
    const job = await prisma.refreshJob.create({
      data: {
        owner: OWNER,
        name: 'came-back-repo',
        status: 'failed',
        lastError: `not_found: 404 Repo ${OWNER}/came-back-repo not found`,
        scheduledFor: new Date(Date.now() + 365 * 24 * 60 * 60_000),
        lockedUntil: null,
      },
    });

    const res = await postClear(clearRequest(job.id.toString()), {
      params: { id: job.id.toString() },
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { ok?: boolean; jobId?: string };
    expect(body.ok).toBe(true);
    expect(body.jobId).toBe(job.id.toString());

    const after = await prisma.refreshJob.findUnique({ where: { id: job.id } });
    expect(after).toBeNull();

    // The audit row is written fire-and-forget; poll briefly.
    let audit = null as Awaited<ReturnType<typeof prisma.auditLog.findFirst>> | null;
    for (let i = 0; i < 20 && audit === null; i++) {
      audit = await prisma.auditLog.findFirst({
        where: {
          action: 'clear_negative_cache',
          targetType: 'refresh_job',
          targetId: job.id.toString(),
        },
      });
      if (audit === null) await new Promise((r) => setTimeout(r, 25));
    }
    expect(audit).not.toBeNull();
    expect(audit?.actorUserId).toBe(adminUserId);
  });

  it('refuses to clear a job whose failure is not the not_found marker', async () => {
    const job = await prisma.refreshJob.create({
      data: {
        owner: OWNER,
        name: 'transient-repo',
        status: 'failed',
        lastError: 'GitHub API timeout',
        scheduledFor: new Date(),
        lockedUntil: null,
      },
    });

    const res = await postClear(clearRequest(job.id.toString()), {
      params: { id: job.id.toString() },
    });
    expect(res.status).toBe(409);
    const after = await prisma.refreshJob.findUnique({ where: { id: job.id } });
    expect(after).not.toBeNull();
  });

  it('refuses to clear a non-failed job even if the text mentions not_found', async () => {
    const job = await prisma.refreshJob.create({
      data: {
        owner: OWNER,
        name: 'pending-repo',
        status: 'pending',
        lastError: 'not_found: stale text left on a re-queued row',
        scheduledFor: new Date(),
        lockedUntil: null,
      },
    });

    const res = await postClear(clearRequest(job.id.toString()), {
      params: { id: job.id.toString() },
    });
    expect(res.status).toBe(409);
    const after = await prisma.refreshJob.findUnique({ where: { id: job.id } });
    expect(after).not.toBeNull();
  });

  it('returns 404 for an unknown id', async () => {
    const res = await postClear(clearRequest('999999999999'), {
      params: { id: '999999999999' },
    });
    expect(res.status).toBe(404);
  });

  it('returns 400 for a non-numeric id', async () => {
    const res = await postClear(clearRequest('not-a-number'), {
      params: { id: 'not-a-number' },
    });
    expect(res.status).toBe(400);
  });
});
