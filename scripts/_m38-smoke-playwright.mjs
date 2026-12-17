// scripts/_m38-smoke-playwright.mjs — Task 7 manual smoke for M38.
// Logs in with audit-admin credentials, visits /admin/system-settings,
// captures the rendered form state and any DB row visible via API.
//
// This is a one-shot verification script; not part of the shipped test suite.
// Run: node scripts/_m38-smoke-playwright.mjs
// Requires: dev:server on :5002 + audit-admin seed user.

import { chromium } from 'playwright';
import { writeFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';

const BASE = 'http://localhost:5002';
const OUT_DIR = join(process.cwd(), 'reports', 'm38-smoke');

async function login(context) {
  // Bypass /init wizard gate.
  await context.addCookies([
    { name: 'ghc_setup_done', value: '1', url: BASE },
  ]);

  // Step 1: GET csrf to receive ghc_csrf cookie.
  const csrfPage = await context.newPage();
  const csrfResp = await csrfPage.goto(`${BASE}/api/admin/auth/csrf`);
  const csrfBody = await csrfResp.json();
  const csrfToken = csrfBody.csrfToken || csrfBody.token;
  await csrfPage.close();

  if (!csrfToken) throw new Error('CSRF token missing from /api/admin/auth/csrf');

  // Step 2: POST /api/admin/auth/login with creds + CSRF token.
  const loginPage = await context.newPage();
  const loginResp = await loginPage.request.post(
    `${BASE}/api/admin/auth/login`,
    {
      data: {
        email: 'm38-smoke@test.local',
        password: 'Sm0ke-Test-Pass!',
        csrf: csrfToken,
      },
      headers: { 'x-csrf-token': csrfToken },
    },
  );
  if (!loginResp.ok()) {
    throw new Error(`Login failed: HTTP ${loginResp.status()} ${await loginResp.text()}`);
  }
  const sessionCookies = await context.cookies();
  const session = sessionCookies.find((c) => c.name === 'ghc_admin_sid');
  await loginPage.close();
  if (!session) throw new Error('Login succeeded but ghc_session cookie not set');
  return { csrfToken, sessionCookie: session };
}

async function main() {
  mkdirSync(OUT_DIR, { recursive: true });

  const browser = await chromium.launch();
  const context = await browser.newContext({ baseURL: BASE });

  console.log('[smoke] logging in...');
  const { csrfToken } = await login(context);
  console.log('[smoke] login OK, csrf prefix:', csrfToken.slice(0, 8));

  // Visit the new M38 admin page.
  const page = await context.newPage();
  const resp = await page.goto(`${BASE}/admin/system-settings`, {
    waitUntil: 'networkidle',
    timeout: 30000,
  });

  const status = resp.status();
  const finalUrl = page.url();
  console.log('[smoke] /admin/system-settings status:', status);
  console.log('[smoke] final URL:', finalUrl);

  // Capture h1 + visible form fields.
  const h1 = await page.locator('h1').first().textContent().catch(() => null);
  console.log('[smoke] h1:', h1);

  const inputs = await page.locator('input[name], textarea[name]').all();
  const fields = [];
  for (const input of inputs) {
    const name = await input.getAttribute('name');
    const value = await input.inputValue();
    const tag = await input.evaluate((el) => el.tagName.toLowerCase());
    fields.push({ name, tag, value });
  }
  console.log('[smoke] form fields:', JSON.stringify(fields, null, 2));

  // Capture HTML for archive.
  const html = await page.content();
  writeFileSync(join(OUT_DIR, 'system-settings.html'), html);

  // Check site chrome rendering still works post-visit.
  const homePage = await context.newPage();
  const homeResp = await homePage.goto(`${BASE}/`, { waitUntil: 'domcontentloaded' });
  const homeTitle = await homePage.title();
  console.log('[smoke] homepage status:', homeResp.status());
  console.log('[smoke] homepage title:', homeTitle);

  // Check status endpoint.
  const statusResp = await homePage.request.get(`${BASE}/api/v1/status`);
  const statusJson = await statusResp.json();
  console.log('[smoke] /api/v1/status keys:', Object.keys(statusJson).join(','));

  await browser.close();
  console.log('[smoke] DONE. Artifacts:', OUT_DIR);
}

main().catch((err) => {
  console.error('[smoke] FAILED:', err);
  process.exit(1);
});
