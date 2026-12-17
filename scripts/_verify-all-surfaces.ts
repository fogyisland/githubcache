/**
 * Full-surface verification against a running dev:server.
 *
 * Probes every page and API route the app exposes and prints a PASS/FAIL
 * table. Admin surfaces are exercised with a real CSRF + login round-trip
 * so they are checked as an authenticated operator, not as an anonymous
 * visitor (which would only prove the 307-to-/login redirect works).
 *
 * Usage:
 *   npx tsx scripts/_verify-all-surfaces.ts <base-url> <admin-email> <admin-password>
 */
const [, , baseArg, email, password] = process.argv;

if (!baseArg || !email || !password) {
  console.error('usage: _verify-all-surfaces.ts <base-url> <admin-email> <admin-password>');
  process.exit(1);
}

const BASE = baseArg.replace(/\/$/, '');

interface Check {
  name: string;
  status: number;
  expected: number[];
  ok: boolean;
  detail: string | undefined;
}

const results: Check[] = [];

async function probe(name: string, path: string, expected: number[], cookie = ''): Promise<void> {
  let status = 0;
  let detail: string | undefined;
  try {
    const res = await fetch(`${BASE}${path}`, {
      headers: cookie ? { cookie } : {},
      redirect: 'manual',
    });
    status = res.status;
    if (!expected.includes(status)) {
      const body = await res.text().catch(() => '');
      detail = body.slice(0, 160).replace(/\s+/g, ' ');
    }
  } catch (error) {
    detail = error instanceof Error ? error.message : String(error);
  }
  results.push({ name, status, expected, ok: expected.includes(status), detail });
}

/** CSRF + login, returning the cookie header for authenticated requests. */
async function login(): Promise<string> {
  const csrfRes = await fetch(`${BASE}/api/admin/auth/csrf`);
  const csrfBody = (await csrfRes.json()) as { csrfToken: string };
  const csrfCookie = (csrfRes.headers.get('set-cookie') ?? '').split(';')[0] ?? '';

  const loginRes = await fetch(`${BASE}/api/admin/auth/login`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-csrf-token': csrfBody.csrfToken,
      cookie: csrfCookie,
    },
    body: JSON.stringify({ email, password, csrf: csrfBody.csrfToken }),
  });
  if (!loginRes.ok) {
    throw new Error(`login failed: ${loginRes.status} ${await loginRes.text()}`);
  }
  const sessionCookie = (loginRes.headers.get('set-cookie') ?? '').split(';')[0] ?? '';
  return [csrfCookie, sessionCookie].filter(Boolean).join('; ');
}

async function main(): Promise<void> {
  console.log(`verifying ${BASE}\n`);

  // ---- anonymous public surface (200, or redirect for gated pages) --------
  console.log('[public]');
  const publicPages = [
    '/',
    '/login',
    '/signup',
    '/get-started',
    '/status',
    '/docs',
    '/docs/api/query',
    '/docs/api/v1-repos',
    '/docs/api/v1-status',
    '/docs/deployment',
    '/docs/development',
  ];
  for (const path of publicPages) {
    await probe(`GET ${path}`, path, [200]);
  }
  await probe('GET /admin (anon redirect)', '/admin', [307]);
  await probe('GET /account (anon redirect)', '/account', [307, 200]);

  // ---- public API ---------------------------------------------------------
  console.log('[public api]');
  await probe('GET /api/v1/status', '/api/v1/status', [200]);
  await probe('GET /api/setup/status', '/api/setup/status', [200]);
  // No X-API-Key -> 401. Public repo lookups are key-gated (see route.ts).
  await probe('GET /api/v1/repos (no key -> 401)', '/api/v1/repos/vercel/next.js', [401]);

  // ---- authenticated admin surface ---------------------------------------
  console.log('[admin — authenticated]');
  const cookie = await login();
  console.log('  login ok\n');

  const adminPages = [
    '/admin',
    '/admin/repositories',
    '/admin/refresh',
    '/admin/refresh-jobs',
    '/admin/queue',
    '/admin/queries',
    '/admin/audit',
    '/admin/api-keys',
    '/admin/github-tokens',
    '/admin/users',
    '/admin/webhooks',
    '/admin/providers',
    '/admin/providers/new',
    '/admin/import',
    '/admin/ingestion',
    '/admin/ingestion-report',
    '/admin/insights',
    '/admin/insights/health',
    '/admin/insights/languages',
    '/admin/insights/stale',
    '/admin/insights/top-repos',
    '/admin/reports',
    '/admin/email',
    '/admin/email/log',
    '/admin/database',
    '/admin/database/schema',
    '/admin/database/operations',
    '/admin/system-settings',
    '/admin/api-settings',
    '/admin/about',
    '/account',
    '/account/keys',
    '/account/keys/request',
    '/account/password',
    '/account/preferences',
  ];
  for (const path of adminPages) {
    await probe(`GET ${path}`, path, [200], cookie);
  }

  // Admin APIs that are safe to GET (idempotent reads).
  await probe('GET /api/admin/status', '/api/admin/status', [200], cookie);
  await probe('GET /api/admin/audit', '/api/admin/audit', [200], cookie);
  // /api/admin/refresh is POST-only; GET must be rejected.
  await probe('GET /api/admin/refresh (POST-only -> 405)', '/api/admin/refresh', [405], cookie);
  await probe('GET /api/admin/reports', '/api/admin/reports', [200], cookie);

  // ---- report -------------------------------------------------------------
  const failed = results.filter((r) => !r.ok);
  console.log('\n--- results ---');
  for (const r of results) {
    const mark = r.ok ? 'PASS' : 'FAIL';
    const expected = r.expected.join('|');
    console.log(`${mark}  ${String(r.status).padEnd(3)} (want ${expected})  ${r.name}`);
    if (!r.ok && r.detail) {
      console.log(`        ${r.detail}`);
    }
  }

  console.log(
    `\n${results.length - failed.length}/${results.length} passed, ${failed.length} failed`,
  );
  if (failed.length > 0) {
    process.exitCode = 1;
  }
}

main().catch((error: unknown) => {
  console.error(error);
  process.exit(1);
});
