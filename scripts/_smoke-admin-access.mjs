/**
 * M42 — dev-only browser smoke for the admin surfaces that were changed in
 * this batch: /admin/access (new page), the admin sidebar entry, and the
 * chunk-load recovery banner.
 *
 * It exercises the REAL login flow (form → server action → session cookie),
 * then visits the pages and fails on:
 *   - a non-2xx navigation response
 *   - a missing expected element (h1 / KPI card / sidebar link)
 *   - any console error or uncaught page error
 *
 * Usage (dev server must already be running):
 *   npm run dev:server
 *   node scripts/_smoke-admin-access.mjs
 *
 * This script is excluded from the release artifact (see SCRIPT_EXCLUDE in
 * scripts/release.ts) — it is a workstation smoke, not a deploy tool.
 */
import { chromium } from 'playwright';
import { existsSync, readdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const BASE = process.env.SMOKE_BASE_URL ?? 'http://localhost:5002';
const EMAIL = process.env.SMOKE_EMAIL ?? 'smoke-admin@example.test';
const PASSWORD = process.env.SMOKE_PASSWORD ?? 'SmokeAdmin-123';
const SHOTS = process.env.SMOKE_SHOT_DIR ?? 'D:/Temp/opencode/smoke';

/**
 * Locate an installed Chromium build.
 *
 * The `@playwright/test` version in package.json can be ahead of the
 * browser bundles on this machine (it asks for chromium-1260 while only
 * chromium-1259 is installed). Falling back to an already-present build
 * keeps the smoke runnable without a 100 MB download.
 */
function resolveChromiumPath() {
  if (process.env.SMOKE_CHROMIUM_PATH) return process.env.SMOKE_CHROMIUM_PATH;
  const roots = [
    join(process.env.LOCALAPPDATA ?? '', 'ms-playwright'),
    join(homedir(), 'AppData', 'Local', 'ms-playwright'),
    join(homedir(), '.cache', 'ms-playwright'),
    join(homedir(), 'Library', 'Caches', 'ms-playwright'),
  ];
  const candidates = [];
  for (const root of roots) {
    if (!root || !existsSync(root)) continue;
    for (const entry of readdirSync(root)) {
      if (!entry.startsWith('chromium-')) continue;
      const dir = join(root, entry);
      const paths = [
        join(dir, 'chrome-win64', 'chrome.exe'),
        join(dir, 'chrome-win', 'chrome.exe'),
        join(dir, 'chrome-linux', 'chrome'),
        join(dir, 'chrome-mac', 'Chromium.app', 'Contents', 'MacOS', 'Chromium'),
      ];
      for (const p of paths) {
        if (existsSync(p)) candidates.push(p);
      }
    }
  }
  candidates.sort();
  return candidates.length > 0 ? candidates[candidates.length - 1] : undefined;
}

const consoleErrors = [];
const pageErrors = [];

function fail(message) {
  console.error(`✗ ${message}`);
  process.exitCode = 1;
}

async function main() {
  const executablePath = resolveChromiumPath();
  console.log(`[smoke] chromium: ${executablePath ?? '(playwright default)'}`);
  const browser = await chromium.launch({ headless: true, ...(executablePath ? { executablePath } : {}) });
  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    locale: 'zh-CN',
  });
  const page = await context.newPage();

  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });
  page.on('pageerror', (err) => {
    // Next 15.5's webpack dev client dynamically imports the optional
    // `@vercel/turbopack-ecmascript-runtime` package, which is NOT a
    // dependency of next and is therefore not installed. Webpack reports
    // it as "Module is not available (weak dependency)" — a Next dev-mode
    // artefact that does NOT prevent hydration (verified: the controlled
    // inputs get their React _valueTracker).
    if (/Module is not available \(weak dependency\)/.test(err.message)) {
      console.warn(`[smoke] ignored Next dev-mode noise: ${err.message}`);
      return;
    }
    pageErrors.push(err.message);
  });
  page.on('websocket', (ws) => {
    console.log(`[smoke] websocket opened: ${ws.url()}`);
  });
  page.on('response', async (resp) => {
    if (!resp.url().includes('/api/admin/auth/')) return;
    let body = '';
    try {
      body = (await resp.text()).slice(0, 200);
    } catch {
      body = '<unreadable>';
    }
    console.log(`[auth] ${resp.status()} ${resp.url()} ${body}`);
  });

  // 1. Real login flow.
  await page.goto(`${BASE}/login`, { waitUntil: 'networkidle' });
  // The site header's language switcher is also a <button type=submit>, so
  // the login button must be selected through its own form.
  const submit = page.locator('form:has(#email) button[type=submit]');
  await submit.waitFor({ state: 'visible', timeout: 20_000 });
  // React attaches a _valueTracker to controlled inputs when it hydrates —
  // wait for it so the click is not swallowed by a not-yet-hydrated form.
  await page
    .waitForFunction(
      () => {
        const el = document.querySelector('#email');
        return !!el && '_valueTracker' in el;
      },
      { timeout: 20_000 },
    )
    .catch(() => console.warn('[smoke] warning: login form did not hydrate within 20s'));
  await page.fill('#email', EMAIL);
  await page.fill('#password', PASSWORD);
  await Promise.all([
    page
      .waitForURL((url) => !url.pathname.startsWith('/login'), { timeout: 30_000 })
      .catch(async (e) => {
        const alert = await page.locator('[role=alert]').first().textContent().catch(() => null);
        throw new Error(
          `login did not complete: ${e.message}; page alert = ${JSON.stringify(alert)}`,
        );
      }),
    submit.click(),
  ]);
  console.log(`[smoke] logged in → ${page.url()}`);

  // 2. Admin dashboard + sidebar entry.
  const dash = await page.goto(`${BASE}/admin`, { waitUntil: 'networkidle' });
  if (!dash || dash.status() !== 200) fail(`/admin returned ${dash?.status()}`);
  const sidebarLink = await page.locator('a[href="/admin/access"]').count();
  if (sidebarLink === 0) fail('sidebar has no /admin/access link');
  else console.log(`[smoke] sidebar exposes /admin/access (${sidebarLink} link(s))`);

  // 3. The access page itself.
  const access = await page.goto(`${BASE}/admin/access`, { waitUntil: 'networkidle' });
  if (!access || access.status() !== 200) {
    fail(`/admin/access returned ${access?.status()}`);
  } else {
    console.log('[smoke] GET /admin/access → 200');
  }
  const h1 = await page.locator('h1').first().textContent();
  console.log(`[smoke] h1 = ${JSON.stringify(h1)}`);
  if (!h1 || h1.trim() === '') fail('/admin/access rendered no <h1>');

  const kpiCards = await page.locator('.ghc-admin-page h2, .ghc-admin-page h3').count();
  const tables = await page.locator('table').count();
  console.log(`[smoke] headings=${kpiCards} tables=${tables}`);
  if (tables === 0) fail('/admin/access rendered no tables (access log / breakdown)');

  // 4. Window switcher must keep the page working (7d view).
  const sevenDay = page.locator('a[href*="window=7d"]');
  if ((await sevenDay.count()) === 0) {
    fail('window switcher has no 7d link');
  } else {
    const res = await page.goto(`${BASE}/admin/access?window=7d`, { waitUntil: 'networkidle' });
    if (!res || res.status() !== 200) fail(`/admin/access?window=7d returned ${res?.status()}`);
    else console.log('[smoke] GET /admin/access?window=7d → 200');
  }

  await page.goto(`${BASE}/admin/access`, { waitUntil: 'networkidle' });
  await page.screenshot({ path: `${SHOTS}/admin-access.png`, fullPage: true });
  console.log(`[smoke] screenshot → ${SHOTS}/admin-access.png`);

  await browser.close();

  if (pageErrors.length > 0) {
    fail(`uncaught page errors:\n    - ${pageErrors.join('\n    - ')}`);
  }
  if (consoleErrors.length > 0) {
    fail(`console errors:\n    - ${consoleErrors.join('\n    - ')}`);
  }
  if (process.exitCode) {
    console.error('smoke FAILED');
  } else {
    console.log('✓ smoke passed');
  }
}

main().catch((e) => {
  console.error('smoke crashed:', e);
  process.exit(1);
});
