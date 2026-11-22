import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { GET as getCsrf } from '@/app/api/admin/auth/csrf/route';
import { POST as postLogin } from '@/app/api/admin/auth/login/route';
import { POST as postRetry } from '@/app/api/admin/refresh-jobs/[id]/retry/route';
import { hashPassword } from '@/lib/auth/password';
import { prisma } from '@/lib/db/client';

/**
 * M40 — the admin "retry" button must not resurrect a negatively cached
 * (repo-not-found) refresh job.
 *
 * ── The bug ──────────────────────────────────────────────────────────
 * `POST /api/admin/refresh-jobs/[id]/retry` flipped a failed job to
 * `status='pending'` and wiped `lastError`:
 *
 *     data: { status: 'pending', scheduledFor: new Date(),
 *             lastError: null, lockedUntil: null }
 *
 * For a job whose `lastError` carried the M32.7.9 negative-cache
 * marker (`not_found: 404 Repo <owner>/<name> not found`), that broke
 * the contract in two independent ways:
 *
 *   1. Wiping `lastError` destroyed the `not_found:` marker, so
 *      `findNotFoundJob()` no longer matched the row.
 *   2. Setting `status='pending'` put the row back where
 *      `claimBatch()` picks it up (it only selects `status='pending'`),
 *      so the scheduler re-fetched a repo that GitHub already said
 *      does not exist — burning pool quota on a guaranteed 404.
 *
 * Worse, `enqueueRefresh()` only dedupes against `status='pending'`
 * rows, so after the retry every subsequent public submit for that
 * repo queued ANOTHER copy. One admin click could start a repeating
 * fetch loop against a dead repo.
 *
 * ── The fix ──────────────────────────────────────────────────────────
 * The route now detects the `not_found:` marker and refuses the retry
 * with a 409, explaining that the marker must be cleared explicitly to
 * re-probe. Ordinary transient failures (403, timeouts, 500s) are
 * still retryable — the guard is narrow on purpose.
 */

const TEST_EMAIL_PREFIX = 'retry-neg-cache-';
const ADMIN_EMAIL = `${TEST_EMAIL_PREFIX}admin-${Date.now()}@example.test`;
const ADMIN_PASSWORD = 'retry-neg-cache-password';
const OWNER = `${TEST_EMAIL_PREFIX}owner`;
const REPO = 'deleted-repo';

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

function retryRequest(id: string): Request {
  return new Request(`http://x/api/admin/refresh-jobs/${id}/retry`, {
    method: 'POST',
    headers: adminHeaders(),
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
  await prisma.auditLog.deleteMany({
    where: { actorUserId: adminUserId },
  });
  await prisma.user.deleteMany({ where: { id: adminUserId } });
});

describe('admin refresh-jobs retry — negative cache guard (M40)', () => {
  it('refuses to retry a negatively cached (not_found) job', async () => {
    const job = await prisma.refreshJob.create({
      data: {
        owner: OWNER,
        name: REPO,
        status: 'failed',
        lastError: `not_found: 404 Repo ${OWNER}/${REPO} not found`,
        scheduledFor: new Date(Date.now() + 365 * 24 * 60 * 60_000),
        lockedUntil: null,
      },
    });

    const res = await postRetry(retryRequest(job.id.toString()), {
      params: { id: job.id.toString() },
    });

    expect(res.status).toBe(409);
    const body = (await res.json()) as { error?: string; code?: string };
    expect(body.code).toBe('conflict');
    expect(body.error).toMatch(/not_found|negatively cached/i);

    // The row must be untouched: still failed, marker intact.
    const after = await prisma.refreshJob.findUnique({ where: { id: job.id } });
    expect(after?.status).toBe('failed');
    expect(after?.lastError).toContain('not_found:');
  });

  it('still allows retrying an ordinary transient failure', async () => {
    const job = await prisma.refreshJob.create({
      data: {
        owner: OWNER,
        name: 'transient-failure-repo',
        status: 'failed',
        lastError: 'GitHub API timeout',
        scheduledFor: new Date(),
        lockedUntil: null,
      },
    });

    const res = await postRetry(retryRequest(job.id.toString()), {
      params: { id: job.id.toString() },
    });

    expect(res.status).toBe(200);
    const after = await prisma.refreshJob.findUnique({ where: { id: job.id } });
    expect(after?.status).toBe('pending');
    expect(after?.lastError).toBeNull();
  });

  it('still allows retrying a stuck in_progress job', async () => {
    const job = await prisma.refreshJob.create({
      data: {
        owner: OWNER,
        name: 'stuck-repo',
        status: 'in_progress',
        lastError: null,
        scheduledFor: new Date(),
        lockedUntil: new Date(Date.now() + 60_000),
      },
    });

    const res = await postRetry(retryRequest(job.id.toString()), {
      params: { id: job.id.toString() },
    });

    expect(res.status).toBe(200);
    const after = await prisma.refreshJob.findUnique({ where: { id: job.id } });
    expect(after?.status).toBe('pending');
    expect(after?.lockedUntil).toBeNull();
  });

  it('does not retry a job whose lastError merely mentions not_found without the marker prefix', async () => {
    // The guard keys on the exact `not_found:` prefix (the M32.7.9
    // marker contract). A different message that happens to contain
    // the words must still be retryable.
    const job = await prisma.refreshJob.create({
      data: {
        owner: OWNER,
        name: 'other-error-repo',
        status: 'failed',
        lastError: 'provider not found: upstream said no',
        scheduledFor: new Date(),
        lockedUntil: null,
      },
    });

    const res = await postRetry(retryRequest(job.id.toString()), {
      params: { id: job.id.toString() },
    });

    expect(res.status).toBe(200);
    const after = await prisma.refreshJob.findUnique({ where: { id: job.id } });
    expect(after?.status).toBe('pending');
  });
});
