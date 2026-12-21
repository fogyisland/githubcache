/**
 * Build a release artifact under `release/githubcache/`.
 *
 * What gets shipped (clean source tree, no dev artefacts):
 *   - package.json + package-lock.json
 *   - tsconfig.json, next.config.mjs, eslint.config.mjs, tailwind.config.ts,
 *     postcss.config.mjs, playwright.config.ts, vitest.config.ts
 *   - prisma/  (schema + all migrations — required for `prisma migrate deploy`)
 *   - messages/ (en.json + zh.json)
 *   - src/  (server.ts + app/ + lib/)
 *   - scripts/  (init.ts + bootstrap helpers; smoke + dev-fetch excluded)
 *   - public/  (Next.js static assets if present)
 *   - .env.example
 *   - CHANGELOG.md, README.md  (operator reference)
 *   - RELEASE.md (this script writes a one-pager for the recipient)
 *
 * What is excluded:
 *   - .git/, .next/, node_modules/, coverage/, test-results/
 *   - tests/, docs/, .superpowers/, tsconfig.tsbuildinfo
 *   - *.log, *.bak, *.tmp
 *   - .env  (secrets — never ship)
 *   - dist/  (legacy dist/ output dir, if any)
 *   - release/  (this script's own output — MUST be excluded, otherwise
 *                each run copies the previous release tree into itself,
 *                nesting `release/githubcache/release/githubcache/...`)
 *
 * Usage:
 *   npm run release                        # uses package.json version
 *   npm run release -- --version 0.2.0     # override
 *
 * Output (single directory, no tarball — ship as-is):
 *   release/githubcache/      (clean source tree, copy to server)
 *
 * Deploy flow the recipient follows (in RELEASE.md):
 *   1. Copy githubcache/ to the server (rsync, scp, USB, ...)
 *   2. cd githubcache
 *   3. npm ci --omit=dev
 *   4. npx prisma generate
 *   5. NODE_ENV=production npm run start:server
 *   6. Visit https://<your-domain>/init in a browser — collect DB credentials,
 *      admin email/password; runs migrate deploy + bootstraps admin + locks /init
 */
import { readFileSync, writeFileSync, mkdirSync, statSync, readdirSync, rmSync } from 'node:fs';
import { join, resolve, dirname, basename } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const DIST = join(ROOT, 'release');

// -----------------------------------------------------------------------------
// CLI / version
// -----------------------------------------------------------------------------

const args = process.argv.slice(2);
const versionOverrideIdx = args.indexOf('--version');
const VERSION = versionOverrideIdx >= 0 && args[versionOverrideIdx + 1]
  ? args[versionOverrideIdx + 1]
  : (JSON.parse(readFileSync(join(ROOT, 'package.json'), 'utf8')) as { version: string }).version;

// -----------------------------------------------------------------------------
// Excludes — never ship these
// -----------------------------------------------------------------------------

// M28.bug16 — server runs npm ci + npm run build itself (node_modules and
// .next contain too many small files to ship). env.ts is now tolerant of
// missing DATABASE_URL at build time, so build succeeds without any stub.
//
// What ships:
//   - source tree (src, prisma, messages, scripts, public)
//   - .env.example (template; init copies this to .env on first run)
//
// What does NOT ship:
//   - .env (secrets — written by wizard on first deploy)
//   - .next, node_modules (recipient runs npm ci + npm run build)
const EXCLUDE_DIRS = new Set([
  '.git',
  '.next',
  'node_modules',
  'coverage',
  'test-results',
  '.superpowers',
  '.claude',
  '.github',
  'tests',
  'dist',
  'release',     // M28.bug27 — exclude this script's own output to prevent
                 // the matryoshka (release/githubcache/release/githubcache/...)
  'backups',
  // M32.6.3 — root-level scratch / debug dirs that crept in during local
  // debugging. None of these are needed for the recipient to run the app.
  // M32.7.1 — these are root-level only; see ROOT_ONLY_EXCLUDE_DIRS below.
  'CLA',
  'reports',
  'testgit',
  'testjson',
  'test',        // ad-hoc shell scripts + dumps, not vitest (which lives in tests/)
  // scripts/ subdirs that hold dev-only utilities, not deploy-time tools.
  'migrations',  // root-only — see ROOT_ONLY_EXCLUDE_DIRS below. The dev-only
                 // backfill helpers in scripts/migrations/ are excluded via a
                 // path-aware rule in shouldExclude().
  'test-ignore-schema',
  // M34.x — orphan patch dir; package.json has no `patches:` field and no
  // postinstall hook runs patch-package, so these .patch files are dead
  // weight in the artifact and would only confuse the recipient.
  'patches',
  // M34.x — fix for ROOT_ONLY_EXCLUDE_DIRS regression: `docs` was only in
  // ROOT_ONLY_EXCLUDE_DIRS, never added to EXCLUDE_DIRS, so shouldExclude()
  // line 278's `EXCLUDE_DIRS.has(name) && ROOT_ONLY_EXCLUDE_DIRS.has(name)`
  // never fired and the whole `docs/` tree leaked into the artifact
  // (admin-data-fetch.md, runbook.md, docs/superpowers/{specs,plans}/).
  // The companion rule for ROOT_ONLY_EXCLUDE_DIRS now fires correctly.
  'docs',
  // M40.1 — `UP/` at the repo root is the operator's staging copy of a
  // previous release artifact (a full built tree, `.next/` included),
  // kept around so it can be rsync'd to the server. It is NOT part of
  // the source tree and must never ship inside a fresh artifact: the
  // recursive copy leaked 462 files / 3.5 MB of stale build output,
  // including the previous artifact's own `.next/` and `.env`, into
  // every release built while the staging dir existed. Paired with the
  // ROOT_ONLY entry so shouldExclude()'s root short-circuit fires.
  'UP',
]);

// M32.7.1 — Dirs in EXCLUDE_DIRS that share names with legitimate src/
// subdirs. These are root-level only and must NOT exclude their src/
// lookalikes. Collisions:
//   - `reports/` (root-level dev logs) vs `src/lib/reports/` (real code)
//   - `test/` (root-level ad-hoc scripts) vs any src/.../test/ Next.js
//     route folder (e.g. `src/app/api/admin/github-tokens/[id]/test/`).
//     The token test endpoint was silently stripped from the release
//     artifact until M32.7.5 caught it.
//   - `migrations/` (root-level `prisma/migrations/` — real schema
//     history required for `prisma migrate deploy`) vs the dev-only
//     backfill helpers under `scripts/migrations/`. The schema-history
//     case was silently stripped until M32.7.6 caught it; the
//     scripts/migrations/ case is now handled via the path-aware carve-out
//     in shouldExclude().
//
// If more collisions appear, add them here. Other root-level scratch
// dirs (CLA, testgit, testjson, test-ignore-schema) are kept in
// EXCLUDE_DIRS only and excluded at any depth — they don't collide
// with src/ subdirs.
const ROOT_ONLY_EXCLUDE_DIRS = new Set([
  'reports',
  'test',
  'migrations',
  // M32.7.8 — `docs/` at the repo root holds dev-only runbooks and
  // superpowers plans. `src/app/docs/` is the public /docs site that
  // ships with the artifact; previous releases silently dropped it
  // because `docs` was in EXCLUDE_DIRS globally (a global rule
  // matches the nested path too, same shape as the M30.9 F1
  // `src/lib/reports/` regression).
  'docs',
  // M40.1 — `UP/` at the repo root is the operator's staging copy of a
  // previous release artifact (a full built tree, `.next/` included),
  // kept around so it can be rsync'd to the server. It is NOT part of
  // the source tree and must never ship inside a fresh artifact: the
  // recursive copy leaked 462 files / 3.5 MB of stale build output,
  // including the previous artifact's own `.next/` and `.env`, into
  // every release built while the staging dir existed. Root-level
  // only — `src/app/UP/` (if ever added) is a legitimate route folder.
  'UP',
]);

const EXCLUDE_FILES = new Set([
  '.env',
  '.env.production',
  '.env.production.local',
  '.env.development',
  '.env.development.local',
  '.env.local',
  '.env.backup',
  '.env.test',
  '.env.tmp',
  'tsconfig.tsbuildinfo',
]);

/**
 * Files that must be excluded, but ONLY at the repo root.
 *
 * M42 — `verify.ts` used to live in EXCLUDE_FILES, which is matched by
 * NAME at ANY depth. That silently stripped `src/lib/api-keys/verify.ts`
 * from the artifact (same failure shape as the M32.7.5 `test/` and the
 * M30.9 `reports/` regressions): the root `verify.ts` is a dev scratch
 * file, but a production module that happens to share the name must ship.
 *
 * The `.env*` entries above deliberately stay global — a credential-shaped
 * file must never ship from any depth.
 */
const ROOT_ONLY_EXCLUDE_FILES = new Set([
  // M34.x — dev-only reference files. The recipient runs the app, they
  // don't need to know how to build/test it locally or read the AI
  // assistant's project guide.
  //   .gitignore — git behaviour (lists node_modules/, .next/, release/
  //                etc). Means nothing to an operator who's just running
  //                `npm ci --omit=dev && npm run start:server`.
  //   CLAUDE.md  — explicitly addresses Claude Code ("Guidance for Claude
  //                Code and other AI assistants"). Shipping it to a
  //                recipient who is not an AI assistant is at best
  //                confusing and at worst leaks project-private decisions.
  'verify.ts',
  '.gitignore',
  'CLAUDE.md',
]);

const EXCLUDE_GLOBS_RE = [
  /\.log$/,
  /\.bak$/,
  // M40.1 — `package.json.bak.up-init` (a hand-made backup of the root
  // package.json) did not match /\.bak$/ because the suffix is
  // `.bak.up-init`, not `.bak`. It leaked into the artifact. Match any
  // `.bak.<anything>` variant so future suffixed backups are covered too.
  /\.bak\./,
  /\.tmp$/,
  /~$/,
  /\.DS_Store$/,
];

// Scripts that are only useful on a dev workstation — not for the recipient.
const SCRIPT_EXCLUDE = new Set([
  'dev-fetch.ts',        // uses local fixtures
  'm21-smoke-provider.ts', // throws when no admin session
  'smoke-session.ts',     // needs a live session cookie
  'list-providers.ts',   // admin utility, not deploy-time
  // M32.6.3 — dev-only debug / verification / smoke / repro scripts. These
  // were useful during local development but the recipient has no use for
  // them; shipping them bloats the artifact and clutters the script dir.
  'debug-admin-header.mjs',
  'debug-csrf-headers.mjs',
  'debug-keys-request.mjs',
  'debug-keys-request-2.mjs',
  'debug-login-flow.mjs',
  'debug-prisma-query.mjs',
  'debug-refresh-jobs-prisma.mjs',
  'debug-refresh-jobs-schema.mjs',
  'debug-rotate-button.mjs',
  'debug-rotate-button-2.mjs',
  'debug-seed-admin.mts',
  'e2e-api-fixture-verify.mjs',
  'gen-fixture-repos.mjs',
  'inspect-error-page.mjs',
  'query-100-repos.mjs',
  'repro-login-404.mjs',
  'smoke-50-repos.mjs',
  'test-client-omit.mjs',
  'test-default-findmany.mjs',
  'test-query-omit.mjs',
  'verify-admin-pages.mjs',
  'verify-btn-primary-fix.mjs',
  'verify-bug17-baseline.mjs',
  'verify-bug17-fix.mjs',
  'verify-flat-fix.mjs',
  'verify-init-schema.ts',
  'verify-list-actions.mjs',
  'verify-list-actions-via-curl.mjs',
  'verify-shield-active.mjs',
  'verify-sync-prod-sql.ts',
  // ad-hoc probes / dev-box utilities — none belong on a deploy target.
  'probe-login.mjs',
  'probe-providers.mjs',
  'probe-providers2.mjs',
  'probe-users.mjs',
  'probe-ports.ps1',
  'probe-status.ps1',
  'port-free.ps1',
  'kill-all-node.ps1',
  'kill-pid-15540.ps1',
  'kill-port-5002.ps1',
  'kill-port.ps1',
  'kill-server-38036.ps1',
  'restart-dev-server.ps1',
  'wait-for-port.ps1',
  'dev-fresh.cjs',
  'dev-fresh.ps1',
  'dev-fresh.sh',
  'next15-await-cookies.mjs',
  'admin-smoke.mjs',
  'admin-smoke-m30-8.mjs',
  'setup-smoke-users.mjs',
  'trace-api-data.mjs',
  'seed-test-key.mjs',
  'seed-token.mjs',
  'load-100.mjs',
  'delete-flat-fix-fixtures.mjs',
  // M42 — NOT excluded: `install-status-trigger.mjs` creates the
  // `users_status_audit` trigger, which Prisma migrations cannot create
  // (BEGIN...END bodies). A fresh recipient MUST be able to run it after
  // `prisma migrate deploy`, otherwise the shadow-audit protection
  // (M31.x.b) is silently absent in production. It sat in SCRIPT_EXCLUDE
  // and was therefore missing from every artifact since M31.x.b.
  'audit-admin.mjs',
  'add-token.mjs',
  // M32.7.8 — one-shot probes / scratch / repro / test scripts that
  // accumulated during local debugging and have no recipient use case.
  // These were never added to SCRIPT_EXCLUDE and crept into past release
  // artifacts. None of them are referenced by `npm run` scripts either.
  '_tmp-probe.mjs',
  'check-jobs.mts',
  'create-raymond-user.mts',
  'enqueue-30-jobs.mts',
  'list-tokens.mts',
  'probe-enqueue.mts',
  'probe-jobs.mts',
  'probe-queue-state.mts',
  'probe-tokens.mts',
  'repro-delete-126.mjs',
  'reset-admin-password.mjs',
  'test-delete-flow.mjs',
  // M36.x — dev-only load testers + ingestion-state debuggers. These
  // were useful during local development (M36, M35 ingestion report,
  // M32.7.x deploy verification) but the recipient has no use for them
  // on a production deploy. Mirror the existing `load-100.mjs` carve-out.
  'load-500.mjs',              // 450-real + 100-fake bulk load tester
  'load-100-mixed.mjs',        // 80-real + 20-fake mix loader
  '_token-state.ts',           // dev-only token pool inspector
  'verify-ingestion-state.ts', // dev-only ingestion diagnostics
  // M38 smoke — dev-only Playwright smoke for /admin/system-settings,
  // not needed on a deploy target.
  '_m38-smoke-playwright.mjs',
  // M42 — dev-only browser smoke for the admin surfaces (logs in through
  // the real form, then checks /admin + /admin/access). It needs a local
  // dev server and a seeded admin account, so it has no place on a
  // deploy target.
  '_smoke-admin-access.mjs',
  // one-shot prod-sync SQL the recipient doesn't need on first deploy —
  // they would only use these if migrating from an older version, and
  // we ship a release note per-version explaining when to run them.
  'sync-prod-api-keys-plaintext.sql',
  'sync-prod-refresh-jobs.sql',
  // M34.x — one-shot dev fixtures + diagnostic scripts accumulated during
  // M34.x development. KEEP these in the local git repo for future
  // re-runs while iterating on admin pages, but DO NOT ship them to the
  // release artifact — the recipient has no use for them, and the seed
  // would even pollute their /admin/repositories view with fake rows.
  // User decision 2026-09-17: "测试中留着，发布到 release 肯定就不需要了".
  'seed-100-repos.cjs',           // 50 real + 50 fake repo fixtures for /admin/repositories visibility
  'list-disabled-users.cjs',      // one-shot diagnostic — list users with status != 0
  'one-shot-enable-raymond.cjs',  // one-shot — re-enable raymond.xu@booming.one (admin account)
]);

// Top-level src/app subdirs that are debug surfaces, not production routes.
const APP_EXCLUDE = new Set([
  // M32.6.3 — api-demo was a temporary page to inspect API responses
  // during M30 development; it has no production audience.
  'api-demo',
]);

// -----------------------------------------------------------------------------
// File collection
// -----------------------------------------------------------------------------

/**
 * Pure path predicate: does `name` (a file or directory entry) living under
 * the repo-relative directory `prefix` belong outside the release artifact?
 *
 * Exported so the exclusion rules can be unit-tested directly instead of via
 * source-text greps. `prefix` is the path of the PARENT directory relative to
 * the repo root, using either separator style (`walk()` builds it with
 * `node:path`). Tests exercise both `/` and `\` prefixes.
 */
export function shouldExclude(name: string, prefix: string): boolean {
  const parts = prefix.split(/[\\/]+/).filter(Boolean);
  // Path-aware guard: dirs that share names with src/ subdirs must only
  // be excluded when they actually live at the repo root. Without this,
  // `src/lib/reports/` (legitimate source) is incorrectly skipped
  // because the root-level `reports/` scratch dir (dev logs, debug PNGs)
  // shares its name. The build then fails on the server with
  // "Module not found: @/lib/reports/ingestion" etc.
  if (EXCLUDE_DIRS.has(name) && ROOT_ONLY_EXCLUDE_DIRS.has(name) && parts.length === 0) return true;
  if (EXCLUDE_DIRS.has(name) && !ROOT_ONLY_EXCLUDE_DIRS.has(name)) return true;
  // M42 — root-only files (`verify.ts`, `.gitignore`, `CLAUDE.md`): the
  // root copy is dev-only, a same-named module deeper in the tree is
  // production code and MUST ship.
  if (ROOT_ONLY_EXCLUDE_FILES.has(name) && parts.length === 0) return true;
  if (EXCLUDE_FILES.has(name)) return true;
  // M40.1 — match the ROOT-LEVEL `scripts/` dir via the relative path
  // parts, not `absPath.includes('\\scripts\\')`. That old check only
  // ever fired on Windows: on POSIX `absPath` uses `/` separators, so
  // every dev-only script in SCRIPT_EXCLUDE (audit-admin.mjs with its
  // hardcoded seed credential, seed-100-repos.cjs, one-shot helpers)
  // shipped in artifacts built on Linux/CI. `parts` is already split on
  // both separator styles, and `parts[0] === 'scripts'` means "relative
  // to ROOT", so nested `src/.../scripts/` dirs are never matched.
  if (SCRIPT_EXCLUDE.has(name) && parts[0] === 'scripts') return true;
  // APP_EXCLUDE keys are checked against the parent path normalized to
  // forward slashes (so the rule works on both Windows and POSIX).
  if (APP_EXCLUDE.has(name) && parts.join('/') === 'src/app') return true;
  // M32.7.6 — scripts/migrations/ holds dev-only backfill helpers
  // (e.g. backfill-pending-jobs.ts). `migrations` is in
  // ROOT_ONLY_EXCLUDE_DIRS so the global rule no longer covers it; this
  // path-aware carve-out keeps the dev-only helpers out of the artifact
  // while letting `prisma/migrations/` ship.
  if (name === 'migrations' && parts.join('/') === 'scripts') return true;
  return EXCLUDE_GLOBS_RE.some((re) => re.test(name));
}

interface CollectedFile {
  src: string;
  dest: string;
}

function walk(dir: string, prefix: string): CollectedFile[] {
  const out: CollectedFile[] = [];
  let entries: string[];
  try {
    entries = readdirSync(dir);
  } catch {
    return out;
  }
  for (const entry of entries) {
    const abs = join(dir, entry);
    const rel = join(prefix, entry);
    let st;
    try {
      st = statSync(abs);
    } catch {
      continue;
    }
    if (st.isDirectory()) {
      if (shouldExclude(entry, prefix)) continue;
      out.push(...walk(abs, rel));
    } else if (st.isFile()) {
      if (shouldExclude(entry, prefix)) continue;
      out.push({ src: abs, dest: rel });
    }
  }
  return out;
}

// -----------------------------------------------------------------------------
// RELEASE.md (recipient-facing one-pager)
// -----------------------------------------------------------------------------

function buildReleaseNotes(files: CollectedFile[]): string {
  // Normalize separators before the prefix test: `dest` is built with
  // `node:path.join`, so on Windows it reads `scripts\init.ts` and the
  // POSIX prefix check below silently produced an empty "Bootstrap
  // scripts" list in RELEASE.md.
  const scriptFiles = files
    .map((f) => f.dest.replace(/\\/g, '/'))
    .filter((d) => d.startsWith('scripts/'));
  // M32.7.4 — prominent warning block BEFORE the TL;DR. Previous cloud
  // deploys ran `npm start` (Next.js only — no scheduler, no pool) and
  // wondered why refresh_jobs never drained. This block makes the right
  // command unmissable. Layer 7 in package.json also adds a `prestart`
  // trap that aborts `npm start` at runtime; this doc is the
  // human-facing counterpart.
  const startWarning = `> **⚠ DO NOT run \`npm start\` — it skips the scheduler + GitHub token pool.**
>
> \`npm start\` runs \`next start\` only. Your \`refresh_jobs\` backlog will never
> drain and \`/api/v1/repos\` will return 503 even with tokens configured.
> Use \`npm run start:server\` (or \`NODE_ENV=production npm run start:server\`)
> for any production deployment. **To pin the listen port to 5002
> explicitly** (default is already 5002 via package.json \`dev:port\`),
> run \`npm run start:5002\` instead — it forwards \`--port 5002\` to
> bootstrap.ts. The \`prestart\` script in package.json also aborts
> \`npm start\` at runtime with this same message.

`;
  return `# githubcache v${VERSION} — deploy guide

This release artefact contains a clean source tree of githubcache v${VERSION},
ready to initialise and start on a fresh server.

${startWarning}## TL;DR

Copy the \`githubcache/\` directory to the server (rsync, scp,
USB — whatever you have), then run:

\`\`\`bash
cd githubcache
npm ci                 # devDeps are required for the build step
npx prisma generate    # writes node_modules/.prisma/client from schema.prisma
npm run build
npm prune --omit=dev   # trim devDeps; keeps the generated client + runtime deps
NODE_ENV=production npm run start:server
\`\`\`

> **Why \`prisma generate\` explicitly?** \`npm ci\` installs the Prisma
> client stub but does not reliably run the generator against this
> schema. Without it \`next build\` fails with
> \`Module '"@prisma/client"' has no exported member 'Theme'\`.
>
> **Why \`npm prune\` instead of a second \`npm ci --omit=dev\`?** A second
> \`npm ci\` wipes \`node_modules\` and takes the generated Prisma client
> with it. \`npm prune --omit=dev\` removes only devDependencies and
> leaves the generated client in place. \`tsx\` (launcher), \`dotenv\`
> (\`.env\` loader) and \`prisma\` (migration CLI) are regular
> dependencies, so they survive the prune.
>
> **Upgrading an existing install?** Delete the stale build first:
> \`rm -rf .next && npm run build\`. Stale chunks can ship
> \`react-dom.development\` and cause React \`startTime\` render errors.

Then open the service in a browser. The middleware redirects every
request to \`/init\` until the wizard completes. The wizard (3 steps):

  1. **DB credentials** — host / port / user / password / database name.
     Server probes the TCP port to confirm a MySQL daemon is listening,
     then writes \`DATABASE_URL\` to \`.env\`. The schema is auto-created
     if missing.
  2. **Admin account** — email + password (≥ 8 chars). Server hashes the
     password (bcrypt) and upserts the user with role=admin.
  3. **Run migrations** — \`prisma migrate deploy\` creates all tables,
     then \`ghc_setup_done=1\` cookie is set for 10 years. \`/init\` is
     locked from this point on; the middleware bounces any future hit
     to \`/\`.

The service listens on \`PORT\` (default \`5002\`).

## Environment variables

Required (init will prompt or read from your shell env):
  - \`DATABASE_URL\`       MySQL connection string (Prisma format)
  - \`SESSION_SECRET\`     ≥32 chars — auto-generated if missing/placeholder

Optional (all have sensible defaults in \`src/lib/config/env.ts\`):
  - \`PORT\`               default 5002
  - \`NODE_ENV\`           set to \`production\`
  - \`LOG_LEVEL\`          \`info\` for prod, \`debug\` for local
  - \`SCHEDULER_TICK_MS\`  default 60000 — \`lockSetupSubtask\` writes 1000 on first init so the shipped artifact drains at ~1 req/sec out of the box
  - \`SCHEDULER_*_SWEEP_HOURS\`  per-facet cadence (M27.5)
  - \`BACKUP_DIR\`, \`BACKUP_KEEP_N\`  (M17)
  - \`EMAIL_DAILY_REPORT_INTERVAL_MS\`, etc.  (M25)
  - \`PRUNE_GITHUB_REQUEST_EVENTS_INTERVAL_MS\`  default 3600000 (1 hour) — cron cadence for the github_request_events prune (M32.7.6)
  - \`PRUNE_REQUEST_LOG_INTERVAL_MS\`  default 3600000 (1 hour) — cron cadence for the request_log error-row prune (M35)
  - \`REQUEST_LOG_RETENTION_DAYS\`  default 7 — error rows older than this are pruned hourly (M35)
  - See \`/docs/deployment\` for the full env-var table.

## What this release contains

  - **Source**: \`src/\` (Next.js app + server entry + library)
  - **Database**: \`prisma/schema.prisma\` + every migration in \`prisma/migrations/\`
  - **i18n**: \`messages/en.json\` + \`messages/zh.json\`
  - **Bootstrap scripts** (\`scripts/\`):
${scriptFiles.map((s) => `    - \`${s}\``).join('\n')}
  - **Static assets**: \`public/\`
  - **Reference docs**: \`README.md\`, \`CHANGELOG.md\`

## What is NOT in this release

  - \`.git/\`, \`.next/\`, \`node_modules/\` — deploy step rebuilds these
  - \`tests/\`, \`docs/\`, \`.superpowers/\` — dev-only, not needed to run
  - \`.env\` — secrets must be provisioned separately per environment

## Changelog

### M35 (2026-09-17) — Ingestion Diagnostic Center

  - New admin page: \`/admin/ingestion-report\` (Operations group, admin-only) — 4 KPI cards + 4 charts (success/failure trend, top failure causes, GitHub upstream status, per-facet pull volume) + paginated failed-jobs table over the last 7 days.
  - Schema: \`request_log\` gains \`last_error TEXT\` + \`error_kind VARCHAR(64)\` + supporting index. Migration \`20260917121200_add_request_log_error\` must be applied via \`npx prisma migrate deploy\`.
  - Cache writes (\`src/lib/cache/write.ts\`), refresh jobs (\`src/lib/jobs/refresh-one.ts\`), and \`/api/v1/repos/{owner}/{name}\` failure paths now record \`error_kind\` + \`last_error\` on every 4xx/5xx.
  - New \`pruneRequestLog(retentionDays)\` cron wrapper + \`setInterval\` (00:15..00:19 UTC window, 15 min after the existing github_request_events prune) — bounds error-row growth at 7 days by default.
  - No new env vars required to enable — both have defaults.

## Post-deploy admin actions

The init script handles the schema and admin user. Two things still need
manual provisioning via the admin UI (or an external secret manager):

1. **GitHub tokens** — visit \`/admin/github-tokens\` and paste at least 2 PATs.
   Until you do, the GitHub token pool is empty and \`/api/v1/repos\` returns 503.

2. **SMTP** (optional) — visit \`/admin/email\` and configure your relay. Without
   it, signup + key approval flows run but the user never gets the email.

## Smoke test (after init + start)

\`\`\`bash
curl http://localhost:5002/api/v1/status
curl http://localhost:5002/docs/api/v1-status
\`\`\`

Both should return 200. \`/api/v1/status\` JSON should report
\`down: false\`, \`tokens.active ≥ 1\`, and \`repositories.total > 0\` once
the scheduler has had ~60s to populate the cache.

## Rollback

Migrations are forward-only. To roll back the app: redeploy the previous
release directory. To roll back the schema: write a follow-up migration that
restores the affected columns / tables — there is no automatic reverse.

## Reference

  - Project home: https://github.com/fogyisland/githubcache
  - Operator runbook: see \`README.md\` and \`/docs/deployment\` (online)
`;
}

// -----------------------------------------------------------------------------
// Main
// -----------------------------------------------------------------------------

function main(): void {
  const releaseDirName = 'githubcache';
  const releaseDir = join(DIST, releaseDirName);

  console.log(`Building release v${VERSION}`);
  console.log(`  → ${releaseDir}`);

  // Collect files first so we know the count for the manifest.
  const files = walk(ROOT, '');

  // M32.7.8 — defensive guard. EXCLUDE_FILES already lists `.env` and
  // every `.env.*` variant (production / local / backup / test / tmp /
  // development), but a future regression in shouldExclude() must not
  // be able to leak secrets into the artifact. If walk() ever returns
  // any env-shaped path we abort immediately rather than write a
  // credentials-bearing file to disk. `.env.example` IS shipped (init
  // copies it to `.env` on first deploy), so it's explicitly allowed.
  const envLeak = files.find((f) => {
    const base = f.dest.split(/[\\/]/).pop() ?? '';
    if (base === '.env.example') return false;
    return /^\.env(\.|$)/.test(base);
  });
  if (envLeak) {
    throw new Error(
      `SECURITY: refused to write ${envLeak.dest} — shouldExclude() did not ` +
      `filter a .env-shaped path. Update EXCLUDE_FILES in scripts/release.ts.`,
    );
  }
  console.log(`  ${files.length} files to copy`);

  // Ensure parent dir exists (idempotent re-runs).
  mkdirSync(dirname(releaseDir), { recursive: true });

  // M40.1 — wipe the output tree before writing. The build used to only
  // ever copy *into* `release/githubcache/`, so any file that was once
  // copied and later became excluded stayed there forever. That is how
  // 462 files of stale `UP/` output (including a `.env` with production
  // secrets) survived several rebuilds and would have been rsync'd to
  // the server. A release artifact must contain exactly the files this
  // run selected — nothing more.
  //
  // Guard: only remove the leaf output dir, never its parent. We compare
  // the resolved paths and refuse to delete anything that isn't the
  // expected `release/<name>` leaf.
  const resolvedReleaseDir = resolve(releaseDir);
  const resolvedParent = resolve(dirname(releaseDir));
  if (resolvedReleaseDir === resolvedParent) {
    throw new Error(
      `SECURITY: refusing to wipe ${resolvedReleaseDir} — resolved to its parent.`,
    );
  }
  if (basename(resolvedParent) !== 'release') {
    throw new Error(
      `SECURITY: refusing to wipe ${resolvedReleaseDir} — parent is ` +
      `${resolvedParent}, expected it to be named "release".`,
    );
  }
  rmSync(resolvedReleaseDir, { recursive: true, force: true });
  mkdirSync(resolvedReleaseDir, { recursive: true });

  // Copy each file into the release tree.
  let copied = 0;
  for (const f of files) {
    const targetPath = join(releaseDir, f.dest);
    mkdirSync(dirname(targetPath), { recursive: true });
    const content = readFileSync(f.src);
    writeFileSync(targetPath, content);
    copied++;
  }
  console.log(`  copied ${copied} files`);

  // Write the recipient-facing release notes inside the tree.
  writeFileSync(join(releaseDir, 'RELEASE.md'), buildReleaseNotes(files));
  console.log(`  wrote RELEASE.md`);

  console.log(`\nRelease ready. Ship the directory:`);
  console.log(`  rsync -av --delete release/${releaseDirName}/  user@server:/opt/${releaseDirName}/`);
  console.log(`\nOn the server:`);
  console.log(`  cd ${releaseDirName}`);
  console.log(`  npm ci                 # devDeps needed for the build`);
  console.log(`  npx prisma generate    # REQUIRED before build`);
  console.log(`  rm -rf .next && npm run build`);
  console.log(`  npm prune --omit=dev   # keeps generated client + runtime deps`);
  console.log(`  NODE_ENV=production npm run start:server`);
  console.log(`  # Browser: hard-refresh (Ctrl+Shift+R) to clear stale chunks`);
}

// Only build when executed directly (`tsx scripts/release.ts` / `npm run
// release`). Importing this module for its `shouldExclude` export — as the
// unit tests do — must NOT trigger a full release build.
const invokedPath = process.argv[1];
if (invokedPath !== undefined && resolve(invokedPath) === fileURLToPath(import.meta.url)) {
  main();
}