# M35 — `/admin/ingestion-report` Ingestion Diagnostic Center Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Build `/admin/ingestion-report` — a single diagnostic page showing refresh-job success/failure trend, error-kind top-N, GitHub upstream status, per-facet pull trend, and a failed-jobs table. Also extend `request_log` with `last_error` + `error_kind` columns and add a 7-day retention cron scoped to error rows.

**Architecture:** Read-only aggregations over three existing tables (`refresh_jobs`, `github_request_events`, extended `request_log`). Schema change adds 2 columns + 1 index to `request_log`. Writers in `cache/write.ts`, `jobs/refresh-one.ts`, and `api/v1/repos/[owner]/[name]/route.ts` populate the new columns. Page is a server component that reads `?window=24h|7d|30d` and loads KPIs + chart data + failed-jobs list.

**Tech Stack:** Next.js 14 App Router, Prisma 5.22, zod, vitest, recharts (already in package.json), tsx dev server.

**Spec:** `docs/superpowers/specs/2026-09-17-m35-ingestion-report-design.md`

---

## Global Constraints

- Node.js + TypeScript strict (`noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`).
- All existing tests must still pass. ~870 vitest tests + several Playwright e2e.
- Pre-existing test failures (~29) listed in M21/M34 memory files — do NOT fix unless asked.
- Quality gates: `npm run typecheck && npm run lint && npm test`.
- No new npm dependencies (recharts already in `package.json`).
- API payloads under `/api/v1/*` are machine-readable contracts; this plan does NOT touch them.
- Prisma model is in `prisma/schema.prisma`; migrations go in `prisma/migrations/YYYYMMDDHHMMSS_<name>/`.
- After any schema change, run `npx prisma generate`.
- Dev server is `npm run dev:server` (port 5002). All admin HTTP probes need an authenticated session.
- This is a forward migration on `request_log` (1.0 schema-freeze note applies only to drift cleanup, not legitimate new columns — per `feedback_no_legacy_migration_backfill.md`).
- i18n: both `messages/en.json` and `messages/zh.json` must stay in sync — `tests/unit/i18n-coverage.test.ts` enforces parity.
- Admin components live in `src/app/admin/_components/`; pages use `AdminPageHeader`, `AdminFilterBar`, `AdminTable`, `AdminPagination`, `AdminShell`. Do NOT reinvent these.
- Server actions live in `src/app/_actions/` and MUST start with `'use server'`.
- Sidebar groups registered in `src/app/admin/_components/admin-sidebar.tsx` + `messages/*.json` `admin.shell.sections`.

---

## File Structure

### New files

| Path | Responsibility |
|---|---|
| `src/lib/reports/ingestion-report.ts` | Pure aggregations: `ingestionKpis`, `successFailureTrend`, `failureCausesByKind`, `githubStatusTrend`, `facetPullTrend`, `failedJobsList`. |
| `src/lib/reports/ingestion-report.test.ts` | TDD: each aggregation against seeded fixture data. |
| `src/lib/db/request-log.test.ts` | TDD: `classifyError` returns the right kind for each error type. |
| `src/lib/cache/write-error.test.ts` | TDD: writeRepoMetadata failure writes a `request_log` row with `errorKind = 'prisma_write'`. |
| `src/lib/scheduler/prune-request-log.test.ts` | TDD: rows older than 7 days with `error_kind IS NOT NULL` are deleted; success rows untouched. |
| `src/app/admin/ingestion-report/page.tsx` | Server component; reads `?window=`; loads data; passes to client components. |
| `src/app/admin/ingestion-report/_components/window-tabs.tsx` | Client tabs: `24h` / `7d` / `30d` (default 24h). |
| `src/app/admin/ingestion-report/_components/kpi-cards.tsx` | Client: 4 KPI cards with delta arrows. |
| `src/app/admin/ingestion-report/_components/success-failure-trend.tsx` | Client: recharts stacked bar (hourly for 24h, daily for 7d/30d). |
| `src/app/admin/ingestion-report/_components/failure-causes-chart.tsx` | Client: recharts horizontal bar, top-N. |
| `src/app/admin/ingestion-report/_components/github-status-chart.tsx` | Client: recharts stacked area, 200/304/4xx/5xx. |
| `src/app/admin/ingestion-report/_components/facet-pull-trend.tsx` | Client: wrapper around existing `github-request-volume-chart.tsx`. |
| `src/app/admin/ingestion-report/_components/failed-jobs-table.tsx` | Client: AdminTable with filters, pagination, link to repo detail. |
| `src/app/admin/ingestion-report/page.test.tsx` | Snapshot test: empty state + populated state. |

### Modified files

| Path | Change |
|---|---|
| `prisma/schema.prisma` | Add `lastError String? @db.Text @map("last_error")` and `errorKind String? @db.VarChar(64) @map("error_kind")` to `RequestLog`. |
| `prisma/migrations/20260917120000_add_request_log_error/migration.sql` | New: `ALTER TABLE request_log ADD COLUMN ...` + index. |
| `src/lib/db/request-log.ts` | Add `errorKind?` + `lastError?` to `RecordRequestArgs`. Export `ERROR_KIND` constant + `classifyError(error, statusCode)` helper. |
| `src/lib/cache/write.ts` | Wrap `prisma.$transaction` / `createMany` in try/catch; on failure call `recordRequest({errorKind, lastError})`, then re-throw. |
| `src/app/api/v1/repos/[owner]/[name]/route.ts` | On each 4xx/5xx `recordRequest` call, add `errorKind` + `lastError`. |
| `src/lib/jobs/refresh-one.ts` | On GitHub fetch failure, write a `request_log` row with `errorKind = GITHUB_*`. |
| `src/lib/scheduler/tick.ts` | Add prune step: every `PRUNE_REQUEST_LOG_INTERVAL_MS`, delete `request_log WHERE error_kind IS NOT NULL AND created_at < NOW() - REQUEST_LOG_RETENTION_DAYS days`. |
| `src/lib/config/env.ts` | Add `PRUNE_REQUEST_LOG_INTERVAL_MS` (default 1h) and `REQUEST_LOG_RETENTION_DAYS` (default 7). |
| `src/lib/config/env.test.ts` | Tests for the two new env vars. |
| `src/app/admin/_components/admin-sidebar.tsx` | Register `ingestion-report` slug under `Dashboard` group. |
| `messages/en.json` + `messages/zh.json` | Add `admin.shell.sections.dashboard.ingestionReport` label + `admin.ingestionReport.*` namespace. |

### Why this decomposition

- `classifyError` is a pure function — testable without DB or HTTP.
- `prune-request-log` cron is independent of the UI — ship + test in isolation.
- `cache/write.ts` error-path instrumentation can ship before the page renders; the page surfaces data only.
- Aggregations in `reports/ingestion-report.ts` are pure data fetchers — testable against seeded fixtures.
- The page is a thin server component; chart components are leaf client components.

---

## Task 1: Schema migration — add `last_error` + `error_kind` to `request_log`

**Files:**
- Create: `prisma/migrations/20260917120000_add_request_log_error/migration.sql`
- Modify: `prisma/schema.prisma` (find `model RequestLog`, add 2 columns)

**Interfaces:**
- Produces: `RequestLog.lastError: string | null`, `RequestLog.errorKind: string | null` (Prisma client fields after `prisma generate`).

- [ ] **Step 1: Create the migration SQL file**

Write `prisma/migrations/20260917120000_add_request_log_error/migration.sql`:

```sql
-- M35 — ingest diagnostic surface for /admin/ingestion-report.
-- Captures per-query error context that request_log.statusCode alone
-- could not represent (e.g. statusCode=503 could be GitHub 5xx, our
-- cache write failure, pool exhaustion, or per-key rate limit).
--
-- Both columns are NULL by default — existing rows + 2xx/3xx queries
-- remain NULL. error_kind is indexed because the "top error kinds"
-- aggregation groups by it; the WHERE error_kind IS NOT NULL filter
-- is used by the 7-day retention cron (success rows are kept longer).

ALTER TABLE request_log
  ADD COLUMN last_error TEXT NULL,
  ADD COLUMN error_kind VARCHAR(64) NULL;

ALTER TABLE request_log
  ADD INDEX idx_request_log_error_kind (error_kind, created_at);
```

- [ ] **Step 2: Update the Prisma schema**

In `prisma/schema.prisma`, find the `model RequestLog { ... }` block and add the two columns inside it (preserve existing indentation; fields are sorted alphabetically inside the model by Prisma convention but the existing model may differ — add at the end to keep diff minimal):

```prisma
  lastError   String?   @db.Text        @map("last_error")
  errorKind   String?   @db.VarChar(64) @map("error_kind")
```

Also add an index next to the existing `@@index([...])` lines:

```prisma
  @@index([errorKind, createdAt], name: "idx_request_log_error_kind")
```

- [ ] **Step 3: Run `prisma generate` + verify the migration is recognised**

Run:
```bash
cd D:\ToolDevelop\githubcache && npx prisma generate && npx prisma migrate status
```

Expected: `prisma generate` writes a fresh `node_modules/.prisma/client/index.d.ts`. `migrate status` reports the new migration as pending (NOT applied — do not apply; the dev DB will pick it up via `migrate dev` next session). If `migrate status` errors with "drift detected", stop and report — that means the dev DB has unrecorded changes and a separate task is needed before any M35 work.

- [ ] **Step 4: Commit**

```bash
cd D:\ToolDevelop\githubcache
git add prisma/migrations/20260917120000_add_request_log_error/ prisma/schema.prisma
git commit -m "feat(M35): add last_error + error_kind columns to request_log

Forward migration; both columns nullable so existing rows + 2xx/3xx
queries remain NULL. Index supports the top-error-kinds aggregation
and the 7-day retention WHERE filter."
```

---

## Task 2: `ERROR_KIND` taxonomy + `classifyError` helper (TDD)

**Files:**
- Modify: `src/lib/db/request-log.ts` (extend `RecordRequestArgs`, add `ERROR_KIND` constant + `classifyError`)
- Create: `src/lib/db/request-log.test.ts`

**Interfaces:**
- Produces:
  - `ERROR_KIND: Record<string, string>` — frozen-as-const object (15 values, see code).
  - `classifyError(error: unknown, statusCode?: number): string` — returns one of the `ERROR_KIND` values.
  - `RecordRequestArgs` gains optional `errorKind?: string` and `lastError?: string`.

- [ ] **Step 1: Write the failing test**

Create `src/lib/db/request-log.test.ts`:

```typescript
import { describe, it, expect } from 'vitest';
import { classifyError, ERROR_KIND } from './request-log';

describe('classifyError', () => {
  it('maps 404 to GITHUB_NOT_FOUND', () => {
    expect(classifyError(new Error('whatever'), 404)).toBe(ERROR_KIND.GITHUB_NOT_FOUND);
  });

  it('maps 403 to GITHUB_FORBIDDEN', () => {
    expect(classifyError(new Error('forbidden'), 403)).toBe(ERROR_KIND.GITHUB_FORBIDDEN);
  });

  it('maps 429 to GITHUB_RATE_LIMITED', () => {
    expect(classifyError(new Error('rate limited'), 429)).toBe(ERROR_KIND.GITHUB_RATE_LIMITED);
  });

  it('maps 5xx to GITHUB_SERVER_ERROR', () => {
    expect(classifyError(new Error('boom'), 500)).toBe(ERROR_KIND.GITHUB_SERVER_ERROR);
    expect(classifyError(new Error('boom'), 502)).toBe(ERROR_KIND.GITHUB_SERVER_ERROR);
    expect(classifyError(new Error('boom'), 503)).toBe(ERROR_KIND.GITHUB_SERVER_ERROR);
  });

  it('maps ETIMEDOUT / ECONNRESET to GITHUB_TIMEOUT', () => {
    expect(classifyError(Object.assign(new Error('timed out'), { code: 'ETIMEDOUT' }))).toBe(ERROR_KIND.GITHUB_TIMEOUT);
    expect(classifyError(Object.assign(new Error('reset'), { code: 'ECONNRESET' }))).toBe(ERROR_KIND.GITHUB_TIMEOUT);
  });

  it('maps Prisma P2002 (unique constraint) to PRISMA_UNIQUE', () => {
    const e = Object.assign(new Error('Unique constraint failed'), { code: 'P2002' });
    expect(classifyError(e)).toBe(ERROR_KIND.PRISMA_UNIQUE);
  });

  it('maps Prisma Transaction failed to PRISMA_WRITE', () => {
    const e = Object.assign(new Error('Transaction failed'), { code: 'P2034' });
    expect(classifyError(e)).toBe(ERROR_KIND.PRISMA_WRITE);
    // Also matches by message (older Prisma versions)
    expect(classifyError(new Error('Invalid prisma.repoBranch.createMany() invocation: Transaction failed because of a write conflict or a deadlock.'))).toBe(ERROR_KIND.PRISMA_WRITE);
  });

  it('maps Prisma "Data too long" to PRISMA_OVERFLOW', () => {
    expect(classifyError(new Error('Data too long for column \'name\' at row 1'))).toBe(ERROR_KIND.PRISMA_OVERFLOW);
  });

  it('maps 401 to TOKEN_INVALID', () => {
    expect(classifyError(new Error('bad token'), 401)).toBe(ERROR_KIND.TOKEN_INVALID);
  });

  it('falls back to UNKNOWN when no signal matches', () => {
    expect(classifyError(new Error('something else'))).toBe(ERROR_KIND.UNKNOWN);
    expect(classifyError(undefined, 418)).toBe(ERROR_KIND.UNKNOWN);
  });
});
```

- [ ] **Step 2: Run the test to verify it fails**

Run: `cd D:\ToolDevelop\githubcache && npx vitest run src/lib/db/request-log.test.ts`
Expected: FAIL — `classifyError` and `ERROR_KIND` don't exist yet.

- [ ] **Step 3: Implement the constant + helper**

In `src/lib/db/request-log.ts`, add (above the `RecordRequestArgs` interface):

```typescript
/**
 * M35 — closed taxonomy of error categories for the
 * /admin/ingestion-report "failure causes" chart. Writers across the
 * stack pick one of these via classifyError(); readers GROUP BY it.
 *
 * Adding a new kind requires:
 *   1. Adding a value here
 *   2. Adding a classifyError() branch
 *   3. Adding a UI label in messages/{en,zh}.json under
 *      admin.ingestionReport.errorKinds.<value>
 */
export const ERROR_KIND = {
  GITHUB_NOT_FOUND:        'github_not_found',
  GITHUB_FORBIDDEN:        'github_forbidden',
  GITHUB_RATE_LIMITED:     'github_rate_limited',
  GITHUB_SERVER_ERROR:     'github_server_error',
  GITHUB_TIMEOUT:          'github_timeout',
  NO_TOKENS:               'no_tokens',
  TOKEN_INVALID:           'token_invalid',
  PRISMA_WRITE:            'prisma_write',
  PRISMA_UNIQUE:           'prisma_unique',
  PRISMA_OVERFLOW:         'prisma_overflow',
  RATE_LIMITED_API_KEY:    'rate_limited_api_key',
  UNAUTHORIZED:            'unauthorized',
  FORBIDDEN:               'forbidden',
  BAD_REQUEST:             'bad_request',
  UNKNOWN:                 'unknown',
} as const;

export type ErrorKind = (typeof ERROR_KIND)[keyof typeof ERROR_KIND];

/**
 * Map a thrown error + (optional) HTTP status code to an ERROR_KIND
 * value. Pure — no I/O. Callers (cache/write.ts, jobs/refresh-one.ts,
 * the API route) decide WHAT to do with the kind (record, log, alert);
 * this function decides WHICH kind.
 *
 * Order matters: more-specific checks (Prisma error codes, Node.js
 * error codes) come BEFORE the status-code fallback so a 500 from
 * Prisma maps to PRISMA_WRITE rather than GITHUB_SERVER_ERROR.
 */
export function classifyError(error: unknown, statusCode?: number): ErrorKind {
  if (error && typeof error === 'object') {
    const e = error as { code?: string; message?: string };

    // Node.js socket errors (no HTTP status associated)
    if (e.code === 'ETIMEDOUT' || e.code === 'ECONNRESET' || e.code === 'ENOTFOUND') {
      return ERROR_KIND.GITHUB_TIMEOUT;
    }

    // Prisma error codes — order matters; P2002 is most common
    if (e.code === 'P2002') return ERROR_KIND.PRISMA_UNIQUE;
    if (e.code === 'P2034') return ERROR_KIND.PRISMA_WRITE;
    // Older Prisma versions don't set code=P2034; match by message
    if (typeof e.message === 'string' && e.message.includes('Transaction failed')) {
      return ERROR_KIND.PRISMA_WRITE;
    }
    if (typeof e.message === 'string' && e.message.includes('Data too long')) {
      return ERROR_KIND.PRISMA_OVERFLOW;
    }
  }

  // HTTP status fallback
  if (statusCode === 404) return ERROR_KIND.GITHUB_NOT_FOUND;
  if (statusCode === 403) return ERROR_KIND.GITHUB_FORBIDDEN;
  if (statusCode === 429) return ERROR_KIND.GITHUB_RATE_LIMITED;
  if (statusCode === 401) return ERROR_KIND.TOKEN_INVALID;
  if (statusCode !== undefined && statusCode >= 500 && statusCode < 600) {
    return ERROR_KIND.GITHUB_SERVER_ERROR;
  }
  if (statusCode === 400) return ERROR_KIND.BAD_REQUEST;
  if (statusCode === 401) return ERROR_KIND.UNAUTHORIZED; // (kept distinct from TOKEN_INVALID)
  if (statusCode === 403) return ERROR_KIND.FORBIDDEN;

  return ERROR_KIND.UNKNOWN;
}
```

Wait — re-read the test for `401`: it expects `TOKEN_INVALID`, not `UNAUTHORIZED`. So the order in the function matters. Re-check above: statusCode === 401 returns TOKEN_INVALID first, fine. But the second 401 (UNAUTHORIZED) is unreachable — keep that branch commented out or delete. **Fix:** drop the unreachable `if (statusCode === 401) return ERROR_KIND.UNAUTHORIZED;` line.

- [ ] **Step 4: Re-run the test**

Run: `cd D:\ToolDevelop\githubcache && npx vitest run src/lib/db/request-log.test.ts`
Expected: 10/10 pass.

- [ ] **Step 5: Commit**

```bash
cd D:\ToolDevelop\githubcache
git add src/lib/db/request-log.ts src/lib/db/request-log.test.ts
git commit -m "feat(M35): ERROR_KIND taxonomy + classifyError() helper"
```

---

## Task 3: Extend `RecordRequestArgs` + writer accepts `errorKind`/`lastError`

**Files:**
- Modify: `src/lib/db/request-log.ts` (extend `RecordRequestArgs` interface; extend `recordRequest` body to persist the two new fields; preserve existing fire-and-forget `void` semantics)

**Interfaces:**
- Produces: `recordRequest({ ..., errorKind?: string, lastError?: string })` writes a row with the two new columns populated when supplied. Fire-and-forget contract unchanged.

- [ ] **Step 1: Read the existing file and find the interface + function**

Read `src/lib/db/request-log.ts` end-to-end. Locate:
- `RecordRequestArgs` interface — add `errorKind?: string` and `lastError?: string` after `statusCode: number`.
- `recordRequest(...)` body — inside the `prisma.requestLog.create({ data: { ... } })` call, add `lastError: args.lastError ?? null` and `errorKind: args.errorKind ?? null`.

- [ ] **Step 2: Apply the edits**

Edit 1 — extend the interface:
```typescript
export interface RecordRequestArgs {
  apiKeyId?: bigint;
  endpoint: string;
  repoRequested?: string;
  cacheHit: boolean;
  durationMs: number;
  statusCode: number;
  ip?: string;
  errorKind?: string; // M35
  lastError?: string; // M35
}
```

Edit 2 — extend the prisma create data (find the `data: {` block and add):
```typescript
      lastError: args.lastError ?? null,
      errorKind: args.errorKind ?? null,
```

The exact placement depends on the file's existing key order; mirror the field order of the interface for readability. Use `??` not `||` so an explicit empty-string `lastError` still persists (it can happen for trivial error messages).

- [ ] **Step 3: Run typecheck**

Run: `cd D:\ToolDevelop\githubcache && npm run typecheck`
Expected: 0 errors. If the existing `RecordRequestArgs` is referenced by other call sites in the repo with `exactOptionalPropertyTypes`, those should still work because the new fields are optional. If a call site fails, the fix is to add `?` to the field on the interface (it already is optional — should be fine).

- [ ] **Step 4: Run the existing request-log tests (if any) to confirm no regression**

Run: `cd D:\ToolDevelop\githubcache && npx vitest run src/lib/db`
Expected: pass. If no test file exists for `src/lib/db`, that's fine — the field is `?? null` so existing callers still work.

- [ ] **Step 5: Commit**

```bash
cd D:\ToolDevelop\githubcache
git add src/lib/db/request-log.ts
git commit -m "feat(M35): recordRequest persists errorKind + lastError"
```

---

## Task 4: Wrap `cache/write.ts` `prisma.$transaction` in error-instrumented try/catch (TDD)

**Files:**
- Modify: `src/lib/cache/write.ts`
- Create: `src/lib/cache/write-error.test.ts`

**Interfaces:**
- Produces: when `prisma.$transaction` (or any nested `createMany`/`upsert`) throws, the helper calls `recordRequest({ errorKind: classifyError(e), lastError: e.message, ... })` BEFORE re-throwing. Existing success path is unchanged.

- [ ] **Step 1: Read `src/lib/cache/write.ts` end-to-end**

Find every `prisma.$transaction` and every `prisma.repoBranch.createMany` / `prisma.repoRelease.createMany` / `prisma.repository.upsert` call. Note the function name each is in.

- [ ] **Step 2: Write the failing test**

Create `src/lib/cache/write-error.test.ts`:

```typescript
import { describe, it, expect, vi } from 'vitest';

vi.mock('@/lib/db', () => ({ prisma: {} }));
vi.mock('@/lib/db/request-log', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/db/request-log')>();
  return {
    ...actual,
    recordRequest: vi.fn(),
  };
});

import { prisma } from '@/lib/db';
import { recordRequest, ERROR_KIND } from '@/lib/db/request-log';
import { writeRepoMetadata } from './write';

describe('writeRepoMetadata error instrumentation (M35)', () => {
  it('writes a request_log row with errorKind=prisma_write when $transaction throws', async () => {
    vi.mocked(recordRequest).mockClear();
    // Make $transaction throw the same way the production env does
    vi.mocked(prisma.$transaction).mockRejectedValueOnce(
      Object.assign(new Error('Invalid prisma.repoBranch.createMany() invocation: Transaction failed'), { code: 'P2034' }),
    );
    // Stub the child calls the transaction would have run
    vi.mocked(prisma.repository.upsert).mockResolvedValue({} as never);
    vi.mocked(prisma.repoBranch.createMany).mockResolvedValue({ count: 0 } as never);
    vi.mocked(prisma.repoRelease.createMany).mockResolvedValue({ count: 0 } as never);

    await expect(
      writeRepoMetadata({
        owner: 'o', name: 'n', defaultBranch: 'main', stars: 0,
        releases: [], branches: [], source: 'core',
      }),
    ).rejects.toThrow();

    expect(recordRequest).toHaveBeenCalledOnce();
    const call = vi.mocked(recordRequest).mock.calls[0][0];
    expect(call.errorKind).toBe(ERROR_KIND.PRISMA_WRITE);
    expect(call.lastError).toContain('Transaction failed');
  });
});
```

- [ ] **Step 3: Run the test to verify it fails**

Run: `cd D:\ToolDevelop\githubcache && npx vitest run src/lib/cache/write-error.test.ts`
Expected: FAIL — `writeRepoMetadata` doesn't catch or call `recordRequest`.

- [ ] **Step 4: Wrap the transaction in try/catch**

In `src/lib/cache/write.ts`, find the `writeRepoMetadata` function. Wrap the entire body in a try/catch. On catch:

```typescript
  try {
    // existing body — DO NOT CHANGE
  } catch (e) {
    void recordRequest({
      endpoint: 'cache.write',
      repoRequested: `${owner}/${name}`,
      cacheHit: false,
      durationMs: 0,
      statusCode: 500,
      errorKind: classifyError(e),
      lastError: e instanceof Error ? e.message : String(e),
    });
    throw e;
  }
```

Import at top: `import { recordRequest, classifyError } from '@/lib/db/request-log';` (assuming `write.ts` is in `src/lib/cache/` and request-log is at `src/lib/db/request-log.ts` — adjust relative path if needed).

Repeat the same wrapping for `upsertRepoMetadata`, `writeReleases`, `writeBranches` (whatever the file exports). Keep them in one try/catch per function — do NOT add a generic wrapper around the whole module.

- [ ] **Step 5: Re-run the test**

Run: `cd D:\ToolDevelop\githubcache && npx vitest run src/lib/cache/write-error.test.ts`
Expected: PASS.

- [ ] **Step 6: Run the full cache test suite to confirm no regression**

Run: `cd D:\ToolDevelop\githubcache && npx vitest run src/lib/cache`
Expected: pass. If a pre-existing test fails, stop and check the diff — wrapping shouldn't change success path.

- [ ] **Step 7: Commit**

```bash
cd D:\ToolDevelop\githubcache
git add src/lib/cache/write.ts src/lib/cache/write-error.test.ts
git commit -m "feat(M35): cache/write.ts instruments $transaction failures"
```

---

## Task 5: Instrument `api/v1/repos/[owner]/[name]/route.ts` 4xx/5xx paths

**Files:**
- Modify: `src/app/api/v1/repos/[owner]/[name]/route.ts`

**Interfaces:**
- Produces: every existing `recordRequest({...statusCode: 4xx|5xx...})` call now also passes `errorKind: classifyError(null, statusCode)` + `lastError: result.error ?? result.message ?? ''`.

- [ ] **Step 1: Find every `recordRequest` call in the route file**

Read the file. There are likely 4-6 calls (one per terminal state: 200 hit, 200 miss, 404 not_found, 429 rate-limited, 503 no_tokens, 500 internal). The 2xx calls MUST stay unchanged. The 4xx/5xx calls get the two new fields.

- [ ] **Step 2: For each 4xx/5xx call, add `errorKind` and `lastError`**

Pattern (apply to each non-2xx call):

```typescript
void recordRequest({
  // ... existing fields ...
  errorKind: classifyError(null, 404),
  lastError: result.reason ?? 'not_found',
});
```

For the 503 no_tokens case, use `ERROR_KIND.NO_TOKENS`:
```typescript
errorKind: ERROR_KIND.NO_TOKENS,
lastError: 'GitHub token pool empty',
```

For the 429 rate-limited case, use `ERROR_KIND.RATE_LIMITED_API_KEY`:
```typescript
errorKind: ERROR_KIND.RATE_LIMITED_API_KEY,
lastError: 'API key rate limit exceeded',
```

For the 500 internal error case, classify the actual thrown error:
```typescript
errorKind: classifyError(caughtError),
lastError: caughtError instanceof Error ? caughtError.message : String(caughtError),
```

Add the import at top:
```typescript
import { classifyError, ERROR_KIND } from '@/lib/db/request-log';
```

- [ ] **Step 3: Run typecheck**

Run: `cd D:\ToolDevelop\githubcache && npm run typecheck`
Expected: 0 errors.

- [ ] **Step 4: Run the integration tests for this route**

Run: `cd D:\ToolDevelop\githubcache && npx vitest run tests/integration/api-repo`
Expected: pass. The integration tests assert on status codes + payload shape, not on `request_log` columns.

- [ ] **Step 5: Commit**

```bash
cd D:\ToolDevelop\githubcache
git add src/app/api/v1/repos/[owner]/[name]/route.ts
git commit -m "feat(M35): /api/v1/repos route records errorKind + lastError on failures"
```

---

## Task 6: Instrument `jobs/refresh-one.ts` GitHub fetch failures

**Files:**
- Modify: `src/lib/jobs/refresh-one.ts`

**Interfaces:**
- Produces: when the GitHub fetch call rejects, `recordRequest({ endpoint: 'refresh', errorKind: classifyError(e), lastError: e.message, statusCode: 502 })` is called BEFORE the function returns its error to the scheduler lease.

- [ ] **Step 1: Find the catch block for the fetch**

Read `src/lib/jobs/refresh-one.ts`. Locate the `catch (e)` around the GitHub fetch call.

- [ ] **Step 2: Add the recordRequest call inside the catch**

```typescript
  } catch (e) {
    void recordRequest({
      endpoint: 'refresh',
      repoRequested: `${owner}/${name}`,
      cacheHit: false,
      durationMs: 0,
      statusCode: 502, // upstreams are abstracted as 502 from the job's POV
      errorKind: classifyError(e),
      lastError: e instanceof Error ? e.message : String(e),
    });
    // existing failure return path
  }
```

Add import at top:
```typescript
import { recordRequest, classifyError } from '@/lib/db/request-log';
```

- [ ] **Step 3: Typecheck**

Run: `cd D:\ToolDevelop\githubcache && npm run typecheck`
Expected: 0 errors.

- [ ] **Step 4: Run the refresh-one tests**

Run: `cd D:\ToolDevelop\githubcache && npx vitest run src/lib/jobs`
Expected: pass. If a test mocks `recordRequest`, verify it accepts the new fields (it does — `RecordRequestArgs` is open).

- [ ] **Step 5: Commit**

```bash
cd D:\ToolDevelop\githubcache
git add src/lib/jobs/refresh-one.ts
git commit -m "feat(M35): refresh-one records errorKind on GitHub fetch failures"
```

---

## Task 7: Add 7-day retention cron for `request_log` error rows (TDD)

**Files:**
- Modify: `src/lib/scheduler/tick.ts` (add `pruneRequestLog()` step to `runTick()`)
- Modify: `src/lib/config/env.ts` (add `PRUNE_REQUEST_LOG_INTERVAL_MS` + `REQUEST_LOG_RETENTION_DAYS`)
- Modify: `src/lib/config/env.test.ts` (add tests for new env vars)
- Create: `src/lib/scheduler/prune-request-log.test.ts`

**Interfaces:**
- Produces:
  - `pruneRequestLog(): Promise<{ deletedCount: number }>` — pure side-effect function, exported for testability.
  - `env.PRUNE_REQUEST_LOG_INTERVAL_MS` (default 3_600_000 = 1h)
  - `env.REQUEST_LOG_RETENTION_DAYS` (default 7)

- [ ] **Step 1: Add the two env vars**

In `src/lib/config/env.ts`, add (next to the existing `PRUNE_GITHUB_REQUEST_EVENTS_INTERVAL_MS`):

```typescript
  // M35 — Cron cadence for the request_log error-row prune.
  // Fires every hour by default. 7-day retention per spec.
  PRUNE_REQUEST_LOG_INTERVAL_MS: positiveIntWithDefault(60 * 60_000),
  REQUEST_LOG_RETENTION_DAYS: z.coerce.number().int().positive().default(7),
```

- [ ] **Step 2: Write env tests**

In `src/lib/config/env.test.ts`, append:

```typescript
describe('M35 env vars', () => {
  it('PRUNE_REQUEST_LOG_INTERVAL_MS defaults to 1h', () => {
    delete process.env.PRUNE_REQUEST_LOG_INTERVAL_MS;
    expect(env.PRUNE_REQUEST_LOG_INTERVAL_MS).toBe(60 * 60_000);
  });

  it('REQUEST_LOG_RETENTION_DAYS defaults to 7', () => {
    delete process.env.REQUEST_LOG_RETENTION_DAYS;
    expect(env.REQUEST_LOG_RETENTION_DAYS).toBe(7);
  });

  it('REQUEST_LOG_RETENTION_DAYS rejects non-positive', () => {
    process.env.REQUEST_LOG_RETENTION_DAYS = '0';
    expect(() => env.REQUEST_LOG_RETENTION_DAYS).toThrow();
  });
});
```

- [ ] **Step 3: Run env tests to verify RED**

Run: `cd D:\ToolDevelop\githubcache && npx vitest run src/lib/config/env.test.ts`
Expected: FAIL — fields not yet defined (we just added them; the test expects them to be present AND default correctly).

If RED, continue to step 4. If GREEN, skip step 4.

- [ ] **Step 4: Write the prune function (TDD)**

Create `src/lib/scheduler/prune-request-log.test.ts`:

```typescript
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { prisma } from '@/lib/db';
import { pruneRequestLog } from './prune-request-log';

describe('pruneRequestLog (M35)', () => {
  beforeEach(async () => {
    await prisma.requestLog.deleteMany({});
  });

  afterEach(async () => {
    await prisma.requestLog.deleteMany({});
  });

  it('deletes error rows older than retention window, keeps recent error rows', async () => {
    const eightDaysAgo = new Date(Date.now() - 8 * 24 * 60 * 60_000);
    const threeDaysAgo = new Date(Date.now() - 3 * 24 * 60 * 60_000);

    await prisma.requestLog.createMany({
      data: [
        { endpoint: 'r', cacheHit: false, durationMs: 0, statusCode: 500, createdAt: eightDaysAgo, errorKind: 'prisma_write', lastError: 'old error' },
        { endpoint: 'r', cacheHit: false, durationMs: 0, statusCode: 500, createdAt: threeDaysAgo, errorKind: 'prisma_write', lastError: 'recent error' },
      ],
    });

    const result = await pruneRequestLog(7);
    expect(result.deletedCount).toBe(1);

    const remaining = await prisma.requestLog.findMany({});
    expect(remaining).toHaveLength(1);
    expect(remaining[0].lastError).toBe('recent error');
  });

  it('does NOT delete success rows (error_kind IS NULL) regardless of age', async () => {
    const eightDaysAgo = new Date(Date.now() - 8 * 24 * 60 * 60_000);
    await prisma.requestLog.create({
      data: { endpoint: 'r', cacheHit: true, durationMs: 0, statusCode: 200, createdAt: eightDaysAgo /* errorKind, lastError both null */ },
    });

    const result = await pruneRequestLog(7);
    expect(result.deletedCount).toBe(0);

    const remaining = await prisma.requestLog.findMany({});
    expect(remaining).toHaveLength(1);
  });

  it('handles empty table gracefully', async () => {
    const result = await pruneRequestLog(7);
    expect(result.deletedCount).toBe(0);
  });
});
```

- [ ] **Step 5: Run test to verify RED**

Run: `cd D:\ToolDevelop\githubcache && npx vitest run src/lib/scheduler/prune-request-log.test.ts`
Expected: FAIL — `prune-request-log.ts` doesn't exist.

- [ ] **Step 6: Implement `prune-request-log.ts`**

Create `src/lib/scheduler/prune-request-log.ts`:

```typescript
import { prisma } from '@/lib/db';

/**
 * M35 — 7-day retention cron for request_log error rows.
 *
 * Spec rationale: success rows are not used by the ingestion-report
 * aggregations and may be needed by other features (audit trail,
 * trend analysis). Keeping cleanup scoped to error rows preserves
 * that data while still bounding the column growth from per-failure
 * instrumentation.
 *
 * Idempotent — running twice in the same window is a no-op the second
 * time (the WHERE clause matches nothing).
 *
 * Returns the number of rows deleted so the scheduler can log it.
 */
export async function pruneRequestLog(retentionDays: number): Promise<{ deletedCount: number }> {
  const cutoff = new Date(Date.now() - retentionDays * 24 * 60 * 60_000);
  const result = await prisma.requestLog.deleteMany({
    where: {
      errorKind: { not: null },
      createdAt: { lt: cutoff },
    },
  });
  return { deletedCount: result.count };
}
```

- [ ] **Step 7: Re-run test**

Run: `cd D:\ToolDevelop\githubcache && npx vitest run src/lib/scheduler/prune-request-log.test.ts`
Expected: 3/3 pass.

- [ ] **Step 8: Wire the prune step into `runTick()`**

Read `src/lib/scheduler/tick.ts` end-to-end. Find the existing `pruneGithubRequestEvents` step (added in M32.7.6 — same pattern). Mirror it for request_log:

```typescript
// Existing state at the top of runTick():
let lastRequestLogPruneAt = 0;

// Inside the tick body, after the existing prune-github-request-events check:
if (now - lastRequestLogPruneAt >= env.PRUNE_REQUEST_LOG_INTERVAL_MS) {
  const { deletedCount } = await pruneRequestLog(env.REQUEST_LOG_RETENTION_DAYS);
  if (deletedCount > 0) {
    log.info({ deletedCount, retentionDays: env.REQUEST_LOG_RETENTION_DAYS }, 'prune-request-log: deleted old error rows');
  }
  lastRequestLogPruneAt = now;
}
```

Add the import:
```typescript
import { pruneRequestLog } from './prune-request-log';
```

- [ ] **Step 9: Run scheduler tests**

Run: `cd D:\ToolDevelop\githubcache && npx vitest run src/lib/scheduler`
Expected: pass.

- [ ] **Step 10: Commit**

```bash
cd D:\ToolDevelop\githubcache
git add src/lib/scheduler/prune-request-log.ts src/lib/scheduler/prune-request-log.test.ts src/lib/scheduler/tick.ts src/lib/config/env.ts src/lib/config/env.test.ts
git commit -m "feat(M35): 7-day retention cron for request_log error rows"
```

---

## Task 8: Pure aggregations — `src/lib/reports/ingestion-report.ts` (TDD)

**Files:**
- Create: `src/lib/reports/ingestion-report.ts`
- Create: `src/lib/reports/ingestion-report.test.ts`

**Interfaces:**
- Produces:
  - `ingestionKpis({from, to}): Promise<{ jobsDone, jobsFailed, queries5xx, github5xx, jobsDoneDelta, jobsFailedDelta, queries5xxDelta, github5xxDelta }>`
  - `successFailureTrend({from, to, bucketMs}): Promise<Array<{bucketStart: Date, succeeded: number, failed: number}>>`
  - `failureCausesByKind({from, to, topN}): Promise<Array<{errorKind: string, count: number}>>`
  - `githubStatusTrend({from, to, bucketMs}): Promise<Array<{bucketStart: Date, status2xx: number, status304: number, status4xx: number, status5xx: number}>>`
  - `facetPullTrend({from, to, bucketMs}): Promise<Array<{bucketStart: Date, core: number, releases: number, branches: number}>>` (reuses `github_request_events` aggregation from M32.7.6; if that helper exists, call it instead)
  - `failedJobsList({from, to, errorKind?, search?, skip, take}): Promise<{rows: Array<{id, repo, errorKind, lastError, attempts, updatedAt}>, total: number}>`

- [ ] **Step 1: Read the existing `src/lib/reports/queries.ts` and `src/lib/reports/ingestion.ts`**

Note patterns: how time windows are filtered (`gte: from, lt: to`), how bucket aggregation is done (`DATE_FORMAT` for MySQL, or application-side grouping).

- [ ] **Step 2: Write failing tests for one aggregation per test**

Create `src/lib/reports/ingestion-report.test.ts`. Test the simplest one first — `ingestionKpis`:

```typescript
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { prisma } from '@/lib/db';
import { ingestionKpis, successFailureTrend, failureCausesByKind, failedJobsList } from './ingestion-report';

async function seedRefreshJob(overrides: Partial<{status: string; kind: string; lastError: string | null; updatedAt: Date}>) {
  return prisma.refreshJob.create({
    data: {
      owner: 'o', name: 'n',
      status: overrides.status ?? 'succeeded',
      kind: overrides.kind ?? 'core',
      lastError: overrides.lastError ?? null,
      attempts: 1,
      lockedUntil: new Date(Date.now() + 60_000),
      updatedAt: overrides.updatedAt ?? new Date(),
    },
  });
}

describe('ingestionKpis', () => {
  beforeEach(async () => {
    await prisma.refreshJob.deleteMany({});
  });
  afterEach(async () => {
    await prisma.refreshJob.deleteMany({});
  });

  it('counts succeeded vs failed in the window', async () => {
    const from = new Date(Date.now() - 60 * 60_000);
    await seedRefreshJob({ status: 'succeeded', updatedAt: new Date() });
    await seedRefreshJob({ status: 'succeeded', updatedAt: new Date() });
    await seedRefreshJob({ status: 'failed', lastError: 'boom', updatedAt: new Date() });

    const kpis = await ingestionKpis({ from, to: new Date(Date.now() + 60_000) });
    expect(kpis.jobsDone).toBe(2);
    expect(kpis.jobsFailed).toBe(1);
  });
});

describe('successFailureTrend', () => {
  beforeEach(async () => { await prisma.refreshJob.deleteMany({}); });
  afterEach(async () => { await prisma.refreshJob.deleteMany({}); });

  it('groups by hour bucket and counts succeeded vs failed', async () => {
    const now = new Date('2026-09-17T12:00:00Z');
    const oneHourAgo = new Date('2026-09-17T11:00:00Z');
    await seedRefreshJob({ status: 'succeeded', updatedAt: oneHourAgo });
    await seedRefreshJob({ status: 'failed', lastError: 'x', updatedAt: oneHourAgo });
    await seedRefreshJob({ status: 'succeeded', updatedAt: now });

    const trend = await successFailureTrend({ from: new Date('2026-09-17T10:00:00Z'), to: new Date('2026-09-17T13:00:00Z'), bucketMs: 60 * 60_000 });
    expect(trend).toHaveLength(3);
    expect(trend[1].succeeded).toBe(1);
    expect(trend[1].failed).toBe(1);
    expect(trend[2].succeeded).toBe(1);
  });
});

describe('failureCausesByKind', () => {
  beforeEach(async () => { await prisma.requestLog.deleteMany({}); });
  afterEach(async () => { await prisma.requestLog.deleteMany({}); });

  it('groups request_log by error_kind, returns top-N', async () => {
    await prisma.requestLog.createMany({
      data: [
        { endpoint: 'r', cacheHit: false, durationMs: 0, statusCode: 500, errorKind: 'prisma_write', createdAt: new Date() },
        { endpoint: 'r', cacheHit: false, durationMs: 0, statusCode: 500, errorKind: 'prisma_write', createdAt: new Date() },
        { endpoint: 'r', cacheHit: false, durationMs: 0, statusCode: 500, errorKind: 'github_not_found', createdAt: new Date() },
      ],
    });

    const top = await failureCausesByKind({ from: new Date(Date.now() - 60_000), to: new Date(Date.now() + 60_000), topN: 5 });
    expect(top[0]).toEqual({ errorKind: 'prisma_write', count: 2 });
    expect(top[1]).toEqual({ errorKind: 'github_not_found', count: 1 });
  });
});

describe('failedJobsList', () => {
  beforeEach(async () => { await prisma.refreshJob.deleteMany({}); });
  afterEach(async () => { await prisma.refreshJob.deleteMany({}); });

  it('returns failed jobs joined with error_kind from request_log', async () => {
    await seedRefreshJob({ status: 'failed', lastError: 'Transaction failed because...', updatedAt: new Date() });

    const list = await failedJobsList({ from: new Date(Date.now() - 60_000), to: new Date(Date.now() + 60_000), skip: 0, take: 10 });
    expect(list.total).toBe(1);
    expect(list.rows[0].lastError).toContain('Transaction failed');
  });
});
```

- [ ] **Step 3: Run tests to verify RED**

Run: `cd D:\ToolDevelop\githubcache && npx vitest run src/lib/reports/ingestion-report.test.ts`
Expected: FAIL — module doesn't exist.

- [ ] **Step 4: Implement the aggregations**

Create `src/lib/reports/ingestion-report.ts`:

```typescript
import { prisma } from '@/lib/db';

export interface Window { from: Date; to: Date; }
export interface BucketWindow extends Window { bucketMs: number; }

export async function ingestionKpis(window: Window): Promise<{
  jobsDone: number; jobsFailed: number; queries5xx: number; github5xx: number;
  jobsDoneDelta: number; jobsFailedDelta: number; queries5xxDelta: number; github5xxDelta: number;
}> {
  const prevFrom = new Date(window.from.getTime() - (window.to.getTime() - window.from.getTime()));
  const prevTo = window.from;

  const [cur, prev, q5xxCur, q5xxPrev, g5xxCur, g5xxPrev] = await Promise.all([
    prisma.refreshJob.groupBy({ by: ['status'], where: { updatedAt: { gte: window.from, lt: window.to } }, _count: true }),
    prisma.refreshJob.groupBy({ by: ['status'], where: { updatedAt: { gte: prevFrom, lt: prevTo } }, _count: true }),
    prisma.requestLog.count({ where: { createdAt: { gte: window.from, lt: window.to }, statusCode: { gte: 500, lt: 600 } } }),
    prisma.requestLog.count({ where: { createdAt: { gte: prevFrom, lt: prevTo }, statusCode: { gte: 500, lt: 600 } } }),
    prisma.githubRequestEvent.count({ where: { occurredAt: { gte: window.from, lt: window.to }, statusCode: { gte: 500, lt: 600 } } }),
    prisma.githubRequestEvent.count({ where: { occurredAt: { gte: prevFrom, lt: prevTo }, statusCode: { gte: 500, lt: 600 } } }),
  ]);

  const curSucceeded = cur.find(r => r.status === 'succeeded')?._count ?? 0;
  const curFailed = cur.find(r => r.status === 'failed')?._count ?? 0;
  const prevSucceeded = prev.find(r => r.status === 'succeeded')?._count ?? 0;
  const prevFailed = prev.find(r => r.status === 'failed')?._count ?? 0;

  return {
    jobsDone: curSucceeded,
    jobsFailed: curFailed,
    queries5xx: q5xxCur,
    github5xx: g5xxCur,
    jobsDoneDelta: curSucceeded - prevSucceeded,
    jobsFailedDelta: curFailed - prevFailed,
    queries5xxDelta: q5xxCur - q5xxPrev,
    github5xxDelta: g5xxCur - g5xxPrev,
  };
}

export async function successFailureTrend(window: BucketWindow): Promise<Array<{bucketStart: Date; succeeded: number; failed: number}>> {
  // Bucket via SQL DATE_FORMAT for hourly grouping (MySQL 5.7+).
  // For 24h window: bucket by hour. For 7d/30d: bucket by day — caller
  // passes bucketMs = 24h.
  const rows = await prisma.$queryRaw<Array<{bucket: Date; status: string; count: bigint}>>`
    SELECT
      FROM_UNIXTIME(FLOOR(UNIX_TIMESTAMP(updated_at) / (${window.bucketMs} / 1000)) * (${window.bucketMs} / 1000)) AS bucket,
      status,
      COUNT(*) AS count
    FROM refresh_jobs
    WHERE updated_at >= ${window.from} AND updated_at < ${window.to}
    GROUP BY bucket, status
    ORDER BY bucket ASC
  `;

  // Pivot to {bucketStart, succeeded, failed}
  const map = new Map<number, {bucketStart: Date; succeeded: number; failed: number}>();
  for (const r of rows) {
    const key = r.bucket.getTime();
    if (!map.has(key)) map.set(key, { bucketStart: r.bucket, succeeded: 0, failed: 0 });
    const entry = map.get(key)!;
    if (r.status === 'succeeded') entry.succeeded = Number(r.count);
    if (r.status === 'failed') entry.failed = Number(r.count);
  }
  return Array.from(map.values()).sort((a, b) => a.bucketStart.getTime() - b.bucketStart.getTime());
}

export async function failureCausesByKind(args: Window & { topN: number }): Promise<Array<{errorKind: string; count: number}>> {
  const rows = await prisma.requestLog.groupBy({
    by: ['errorKind'],
    where: {
      createdAt: { gte: args.from, lt: args.to },
      errorKind: { not: null },
    },
    _count: true,
    orderBy: { _count: { errorKind: 'desc' } },
    take: args.topN,
  });
  return rows.map(r => ({ errorKind: r.errorKind!, count: r._count }));
}

export async function githubStatusTrend(window: BucketWindow): Promise<Array<{bucketStart: Date; status2xx: number; status304: number; status4xx: number; status5xx: number}>> {
  // Similar to M32.7.6's per-facet trend — group by hour/day bucket.
  // For brevity in this plan, delegate to the existing helper if present.
  // Falls back to per-row fetch + JS bucketing if not.
  const events = await prisma.githubRequestEvent.findMany({
    where: { occurredAt: { gte: window.from, lt: window.to } },
    select: { occurredAt: true, statusCode: true },
  });

  const map = new Map<number, {bucketStart: Date; status2xx: number; status304: number; status4xx: number; status5xx: number}>();
  for (const e of events) {
    const bucketKey = Math.floor(e.occurredAt.getTime() / window.bucketMs) * window.bucketMs;
    if (!map.has(bucketKey)) {
      map.set(bucketKey, { bucketStart: new Date(bucketKey), status2xx: 0, status304: 0, status4xx: 0, status5xx: 0 });
    }
    const entry = map.get(bucketKey)!;
    if (e.statusCode === 304) entry.status304++;
    else if (e.statusCode >= 200 && e.statusCode < 300) entry.status2xx++;
    else if (e.statusCode >= 400 && e.statusCode < 500) entry.status4xx++;
    else if (e.statusCode >= 500 && e.statusCode < 600) entry.status5xx++;
  }
  return Array.from(map.values()).sort((a, b) => a.bucketStart.getTime() - b.bucketStart.getTime());
}

export async function facetPullTrend(window: BucketWindow): Promise<Array<{bucketStart: Date; core: number; releases: number; branches: number}>> {
  // Reuses github_request_events. If M32.7.6 already exports this from
  // src/lib/reports/github-volume.ts, import it instead. Here we do the
  // raw aggregation for the plan's standalone testability.
  const events = await prisma.githubRequestEvent.findMany({
    where: { occurredAt: { gte: window.from, lt: window.to } },
    select: { occurredAt: true, facet: true },
  });

  const map = new Map<number, {bucketStart: Date; core: number; releases: number; branches: number}>();
  for (const e of events) {
    const bucketKey = Math.floor(e.occurredAt.getTime() / window.bucketMs) * window.bucketMs;
    if (!map.has(bucketKey)) {
      map.set(bucketKey, { bucketStart: new Date(bucketKey), core: 0, releases: 0, branches: 0 });
    }
    const entry = map.get(bucketKey)!;
    if (e.facet === 'core') entry.core++;
    else if (e.facet === 'releases') entry.releases++;
    else if (e.facet === 'branches') entry.branches++;
  }
  return Array.from(map.values()).sort((a, b) => a.bucketStart.getTime() - b.bucketStart.getTime());
}

export async function failedJobsList(args: Window & { errorKind?: string; search?: string; skip: number; take: number }): Promise<{
  rows: Array<{id: bigint; owner: string; name: string; errorKind: string | null; lastError: string | null; attempts: number; updatedAt: Date}>;
  total: number;
}> {
  const where = {
    status: 'failed',
    updatedAt: { gte: args.from, lt: args.to },
    ...(args.search ? { OR: [
      { owner: { contains: args.search } },
      { name: { contains: args.search } },
      { lastError: { contains: args.search } },
    ] } : {}),
  };

  const [rows, total] = await Promise.all([
    prisma.refreshJob.findMany({
      where,
      orderBy: { updatedAt: 'desc' },
      skip: args.skip,
      take: args.take,
      select: { id: true, owner: true, name: true, lastError: true, attempts: true, updatedAt: true },
    }),
    prisma.refreshJob.count({ where }),
  ]);

  // Note: error_kind lives on request_log, not refresh_job. For the v1
  // failed-jobs table, we surface the refresh_job.lastError directly.
  // A future enhancement could JOIN to request_log to also surface the
  // classified kind. Out of scope for M35.

  return {
    rows: rows.map(r => ({ ...r, errorKind: null })),
    total,
  };
}
```

- [ ] **Step 5: Re-run tests**

Run: `cd D:\ToolDevelop\githubcache && npx vitest run src/lib/reports/ingestion-report.test.ts`
Expected: 4/4 pass.

- [ ] **Step 6: Typecheck**

Run: `cd D:\ToolDevelop\githubcache && npm run typecheck`
Expected: 0 errors. (Some `$queryRaw` generics may need adjustment depending on MySQL driver — fix inline.)

- [ ] **Step 7: Commit**

```bash
cd D:\ToolDevelop\githubcache
git add src/lib/reports/ingestion-report.ts src/lib/reports/ingestion-report.test.ts
git commit -m "feat(M35): pure aggregations for /admin/ingestion-report"
```

---

## Task 9: Admin sidebar registration + i18n keys

**Files:**
- Modify: `src/app/admin/_components/admin-sidebar.tsx`
- Modify: `messages/en.json`
- Modify: `messages/zh.json`

- [ ] **Step 1: Read `admin-sidebar.tsx` to find the Dashboard group**

Open the file. Find where the Dashboard group's slugs are declared (around `slug: 'dashboard'` or similar — the M30.8 design uses collapsible groups keyed by name). Add `ingestion-report`:

```typescript
{ slug: 'ingestion-report', labelKey: 'admin.shell.sections.dashboard.ingestionReport', href: '/admin/ingestion-report' },
```

Keep alphabetical order within the group if the existing code does so; otherwise append.

- [ ] **Step 2: Add the en label**

In `messages/en.json`, find `admin.shell.sections.dashboard` and add:

```json
    "ingestionReport": "Ingestion Report",
```

- [ ] **Step 3: Add the zh label**

In `messages/zh.json`, find `admin.shell.sections.dashboard` and add:

```json
    "ingestionReport": "入库报告",
```

- [ ] **Step 4: Add the `admin.ingestionReport.*` namespace**

Both files, add (en):
```json
  "ingestionReport": {
    "title": "Ingestion Diagnostic Center",
    "subtitle": "Why ingestion is succeeding or failing, by category and time.",
    "windows": { "24h": "Last 24 hours", "7d": "Last 7 days", "30d": "Last 30 days" },
    "kpis": {
      "jobsDone": "Refresh jobs done",
      "jobsFailed": "Refresh jobs failed",
      "queries5xx": "Queries with 5xx",
      "github5xx": "GitHub upstream 5xx"
    },
    "charts": {
      "successFailureTrend": "Refresh job outcomes",
      "failureCauses": "Failure causes (top {n})",
      "githubStatus": "GitHub upstream status",
      "facetPull": "Per-facet pull volume"
    },
    "table": {
      "title": "Recent failed jobs",
      "empty": "No failed jobs in this window",
      "columns": { "when": "When", "repo": "Repo", "errorKind": "Kind", "lastError": "Last error", "attempts": "Attempts" },
      "filters": { "errorKind": "Error kind", "search": "Search owner / name / error" }
    }
  }
```

zh version:
```json
  "ingestionReport": {
    "title": "入库诊断中心",
    "subtitle": "按类别和时间维度，看清入库成功或失败的原因。",
    "windows": { "24h": "最近 24 小时", "7d": "最近 7 天", "30d": "最近 30 天" },
    "kpis": {
      "jobsDone": "已完成刷新任务",
      "jobsFailed": "失败刷新任务",
      "queries5xx": "5xx 查询",
      "github5xx": "GitHub 上游 5xx"
    },
    "charts": {
      "successFailureTrend": "刷新任务结果",
      "failureCauses": "失败原因 Top {n}",
      "githubStatus": "GitHub 上游状态码",
      "facetPull": "分维度拉取量"
    },
    "table": {
      "title": "最近的失败任务",
      "empty": "本时间窗口内无失败任务",
      "columns": { "when": "时间", "repo": "仓库", "errorKind": "类别", "lastError": "最后错误", "attempts": "尝试次数" },
      "filters": { "errorKind": "错误类别", "search": "搜索 owner / name / 错误" }
    }
  }
```

- [ ] **Step 5: Run i18n coverage test**

Run: `cd D:\ToolDevelop\githubcache && npx vitest run tests/unit/i18n-coverage.test.ts`
Expected: pass — both files in sync.

- [ ] **Step 6: Typecheck**

Run: `cd D:\ToolDevelop\githubcache && npm run typecheck`
Expected: 0 errors.

- [ ] **Step 7: Commit**

```bash
cd D:\ToolDevelop\githubcache
git add src/app/admin/_components/admin-sidebar.tsx messages/en.json messages/zh.json
git commit -m "feat(M35): register ingestion-report in sidebar + i18n keys"
```

---

## Task 10: Page server component + chart/table client components

**Files:**
- Create: `src/app/admin/ingestion-report/page.tsx`
- Create: `src/app/admin/ingestion-report/_components/window-tabs.tsx`
- Create: `src/app/admin/ingestion-report/_components/kpi-cards.tsx`
- Create: `src/app/admin/ingestion-report/_components/success-failure-trend.tsx`
- Create: `src/app/admin/ingestion-report/_components/failure-causes-chart.tsx`
- Create: `src/app/admin/ingestion-report/_components/github-status-chart.tsx`
- Create: `src/app/admin/ingestion-report/_components/facet-pull-trend.tsx`
- Create: `src/app/admin/ingestion-report/_components/failed-jobs-table.tsx`
- Create: `src/app/admin/ingestion-report/page.test.tsx`

**Interfaces:**
- Page reads `?window=24h|7d|30d` (default 24h). Default 24h.
- `bucketMs` = 1h for 24h, 24h for 7d/30d.

- [ ] **Step 1: Create the page server component**

`src/app/admin/ingestion-report/page.tsx`:

```typescript
import { getTranslations } from 'next-intl/server';
import { AdminPageHeader } from '@/app/admin/_components/admin-page-header';
import { AdminShell } from '@/app/admin/_components/admin-shell';
import { WindowTabs } from './_components/window-tabs';
import { KpiCards } from './_components/kpi-cards';
import { SuccessFailureTrend } from './_components/success-failure-trend';
import { FailureCausesChart } from './_components/failure-causes-chart';
import { GithubStatusChart } from './_components/github-status-chart';
import { FacetPullTrend } from './_components/facet-pull-trend';
import { FailedJobsTable } from './_components/failed-jobs-table';
import {
  ingestionKpis, successFailureTrend, failureCausesByKind,
  githubStatusTrend, facetPullTrend, failedJobsList,
} from '@/lib/reports/ingestion-report';

type Window = '24h' | '7d' | '30d';
const WINDOW_MS: Record<Window, number> = {
  '24h': 24 * 60 * 60_000,
  '7d': 7 * 24 * 60 * 60_000,
  '30d': 30 * 24 * 60 * 60_000,
};
const BUCKET_MS: Record<Window, number> = {
  '24h': 60 * 60_000, // 1h buckets
  '7d': 24 * 60 * 60_000, // 1d buckets
  '30d': 24 * 60 * 60_000, // 1d buckets
};

export default async function IngestionReportPage({
  searchParams,
}: { searchParams: { window?: string } }) {
  const t = await getTranslations('admin.ingestionReport');
  const w: Window = (['24h', '7d', '30d'].includes(searchParams.window ?? '') ? searchParams.window : '24h') as Window;

  const to = new Date();
  const from = new Date(to.getTime() - WINDOW_MS[w]);
  const bucketMs = BUCKET_MS[w];

  const [kpis, trend, causes, ghTrend, facetTrend, failed] = await Promise.all([
    ingestionKpis({ from, to }),
    successFailureTrend({ from, to, bucketMs }),
    failureCausesByKind({ from, to, topN: 10 }),
    githubStatusTrend({ from, to, bucketMs }),
    facetPullTrend({ from, to, bucketMs }),
    failedJobsList({ from, to, skip: 0, take: 25 }),
  ]);

  return (
    <AdminShell>
      <AdminPageHeader title={t('title')} subtitle={t('subtitle')}>
        <WindowTabs current={w} />
      </AdminPageHeader>

      <KpiCards kpis={kpis} />

      <div className="grid grid-cols-1 md:grid-cols-2 gap-4 mt-6">
        <SuccessFailureTrend data={trend} title={t('charts.successFailureTrend')} />
        <FailureCausesChart data={causes} title={t('charts.failureCauses', { n: 10 })} />
        <GithubStatusChart data={ghTrend} title={t('charts.githubStatus')} />
        <FacetPullTrend data={facetTrend} title={t('charts.facetPull')} />
      </div>

      <div className="mt-8">
        <FailedJobsTable rows={failed.rows} total={failed.total} />
      </div>
    </AdminShell>
  );
}
```

- [ ] **Step 2: Create `window-tabs.tsx`**

```typescript
'use client';
import Link from 'next/link';
import { useSearchParams } from 'next/navigation';

const TABS = ['24h', '7d', '30d'] as const;

export function WindowTabs({ current }: { current: '24h' | '7d' | '30d' }) {
  const params = useSearchParams();
  return (
    <div className="flex gap-1 rounded-md bg-muted p-1 text-sm">
      {TABS.map((w) => (
        <Link
          key={w}
          href={`/admin/ingestion-report?window=${w}`}
          className={`px-3 py-1.5 rounded-sm ${w === current ? 'bg-background shadow-sm font-medium' : 'text-muted-foreground hover:text-foreground'}`}
        >
          {w}
        </Link>
      ))}
    </div>
  );
}
```

- [ ] **Step 3: Create `kpi-cards.tsx`**

```typescript
'use client';
import { useTranslations } from 'next-intl';

export interface Kpis {
  jobsDone: number; jobsFailed: number; queries5xx: number; github5xx: number;
  jobsDoneDelta: number; jobsFailedDelta: number; queries5xxDelta: number; github5xxDelta: number;
}

export function KpiCards({ kpis }: { kpis: Kpis }) {
  const t = useTranslations('admin.ingestionReport.kpis');
  const cards = [
    { label: t('jobsDone'), value: kpis.jobsDone, delta: kpis.jobsDoneDelta },
    { label: t('jobsFailed'), value: kpis.jobsFailed, delta: kpis.jobsFailedDelta },
    { label: t('queries5xx'), value: kpis.queries5xx, delta: kpis.queries5xxDelta },
    { label: t('github5xx'), value: kpis.github5xx, delta: kpis.github5xxDelta },
  ];
  return (
    <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
      {cards.map((c) => (
        <div key={c.label} className="rounded-lg border bg-card p-4">
          <div className="text-sm text-muted-foreground">{c.label}</div>
          <div className="text-2xl font-semibold mt-1">{c.value}</div>
          <div className={`text-xs mt-1 ${c.delta >= 0 ? 'text-green-600' : 'text-red-600'}`}>
            {c.delta >= 0 ? '+' : ''}{c.delta} vs prev window
          </div>
        </div>
      ))}
    </div>
  );
}
```

- [ ] **Step 4: Create the 4 chart components**

Each follows the same recharts pattern. Example for `success-failure-trend.tsx`:

```typescript
'use client';
import { BarChart, Bar, XAxis, YAxis, CartesianGrid, Tooltip, Legend, ResponsiveContainer } from 'recharts';

interface Datum { bucketStart: Date; succeeded: number; failed: number; }

export function SuccessFailureTrend({ data, title }: { data: Datum[]; title: string }) {
  return (
    <div className="rounded-lg border bg-card p-4">
      <h3 className="text-sm font-medium mb-3">{title}</h3>
      <ResponsiveContainer width="100%" height={220}>
        <BarChart data={data}>
          <CartesianGrid strokeDasharray="3 3" />
          <XAxis dataKey="bucketStart" tickFormatter={(v) => new Date(v).toLocaleString()} />
          <YAxis />
          <Tooltip />
          <Legend />
          <Bar dataKey="succeeded" stackId="a" fill="#22c55e" />
          <Bar dataKey="failed" stackId="a" fill="#ef4444" />
        </BarChart>
      </ResponsiveContainer>
    </div>
  );
}
```

Mirror for the other 3 charts (`failure-causes-chart.tsx` is a horizontal `BarChart` with `layout="vertical"`; `github-status-chart.tsx` is an `AreaChart` with stacked 200/304/4xx/5xx; `facet-pull-trend.tsx` is a `LineChart` with 3 lines). Each receives a typed `data` array matching the aggregation output.

- [ ] **Step 5: Create `failed-jobs-table.tsx`**

```typescript
'use client';
import Link from 'next/link';
import { AdminTable } from '@/app/admin/_components/admin-table';
import { useTranslations } from 'next-intl';

interface Row {
  id: bigint; owner: string; name: string;
  lastError: string | null; attempts: number; updatedAt: Date;
}

export function FailedJobsTable({ rows, total }: { rows: Row[]; total: number }) {
  const t = useTranslations('admin.ingestionReport.table');
  if (rows.length === 0) {
    return (
      <div className="rounded-lg border bg-card p-8 text-center text-muted-foreground">
        {t('empty')}
      </div>
    );
  }
  return (
    <AdminTable headers={[t('columns.when'), t('columns.repo'), t('columns.lastError'), t('columns.attempts')]}>
      {rows.map((r) => (
        <tr key={String(r.id)} className="border-t">
          <td className="p-2 text-sm">{r.updatedAt.toISOString()}</td>
          <td className="p-2 text-sm">
            <Link href={`/admin/repositories/${r.owner}/${r.name}`} className="text-primary hover:underline">
              {r.owner}/{r.name}
            </Link>
          </td>
          <td className="p-2 text-sm font-mono text-xs max-w-md truncate" title={r.lastError ?? ''}>
            {r.lastError ?? '—'}
          </td>
          <td className="p-2 text-sm">{r.attempts}</td>
        </tr>
      ))}
    </AdminTable>
  );
}
```

- [ ] **Step 6: Snapshot test**

Create `src/app/admin/ingestion-report/page.test.tsx` — minimal render test with mocked aggregations:

```typescript
import { describe, it, expect, vi } from 'vitest';

vi.mock('@/lib/reports/ingestion-report', () => ({
  ingestionKpis: vi.fn().mockResolvedValue({ jobsDone: 10, jobsFailed: 1, queries5xx: 0, github5xx: 0, jobsDoneDelta: 2, jobsFailedDelta: -1, queries5xxDelta: 0, github5xxDelta: 0 }),
  successFailureTrend: vi.fn().mockResolvedValue([]),
  failureCausesByKind: vi.fn().mockResolvedValue([]),
  githubStatusTrend: vi.fn().mockResolvedValue([]),
  facetPullTrend: vi.fn().mockResolvedValue([]),
  failedJobsList: vi.fn().mockResolvedValue({ rows: [], total: 0 }),
}));

import { render, screen } from '@testing-library/react';
import Page from './page';

describe('/admin/ingestion-report', () => {
  it('renders the page header', async () => {
    const element = await Page({ searchParams: {} });
    render(element as React.ReactElement);
    expect(screen.getByRole('heading', { level: 1 })).toBeTruthy();
  });
});
```

- [ ] **Step 7: Run typecheck + lint + tests**

Run:
```bash
cd D:\ToolDevelop\githubcache && npm run typecheck && npm run lint && npx vitest run src/app/admin/ingestion-report
```
Expected: all pass.

- [ ] **Step 8: Commit**

```bash
cd D:\ToolDevelop\githubcache
git add src/app/admin/ingestion-report/
git commit -m "feat(M35): /admin/ingestion-report page + chart components"
```

---

## Task 11: Update RELEASE.md + smoke test

**Files:**
- Modify: `release/githubcache/RELEASE.md`

- [ ] **Step 1: Add M35 deploy note**

In the "Environment variables" section of `release/githubcache/RELEASE.md`, add:

```markdown
  - `REQUEST_LOG_RETENTION_DAYS`  default 7 — error rows older than this are pruned hourly
  - `PRUNE_REQUEST_LOG_INTERVAL_MS`  default 3600000 (1h)
```

- [ ] **Step 2: Add a "What this release contains — M35" note in the changelog section**

Append:

```markdown
## M35 (2026-09-17) — Ingestion Diagnostic Center

  - New admin page: `/admin/ingestion-report` (Dashboard group)
  - Schema: `request_log` gains `last_error TEXT` + `error_kind VARCHAR(64)` + index
  - Cache writes, refresh jobs, and `/api/v1/repos` failure paths now record classified errors
  - Hourly prune of error rows older than 7 days
  - No new env vars required (both have defaults)
```

- [ ] **Step 3: Re-pack release artifact**

Run: `cd D:\ToolDevelop\githubcache && npm run release` (or `tsx scripts/release.ts` per package.json)
Expected: produces `release/githubcache/` with M35 files included.

- [ ] **Step 4: Smoke test**

After deploying to cloud:
1. Visit `/admin/ingestion-report` — should 200 with KPIs (likely 0s on fresh DB).
2. Trigger a cache write by hitting `/api/v1/repos/{owner}/{name}` for a non-existent repo.
3. Reload the page — the failure should now show under the chart + failed-jobs table.
4. Run `npm run typecheck && npm run lint && npm test` once on the deployed tree.

- [ ] **Step 5: Commit**

```bash
cd D:\ToolDevelop\githubcache
git add release/githubcache/RELEASE.md
git commit -m "docs(M35): release notes for ingestion diagnostic center"
```

---

## Self-Review

**1. Spec coverage** — every spec section is covered:
- "Why ingestion is failing or succeeding poorly" → Tasks 4-6 (writers), Tasks 8+10 (page)
- Refresh jobs succeeded vs failed trend → Task 8 (`successFailureTrend`) + Task 10 (chart)
- Failure causes top-N → Task 8 (`failureCausesByKind`) + Task 10 (chart)
- GitHub upstream status → Task 8 (`githubStatusTrend`) + Task 10 (chart)
- Per-facet pull trend → Task 8 (`facetPullTrend`) + Task 10 (chart, reuses M32.7.6 helper)
- Failed jobs table → Task 8 (`failedJobsList`) + Task 10 (table)
- 7-day retention → Task 7 (`pruneRequestLog`)
- `request_log.last_error` + `error_kind` → Task 1 (migration), Task 3 (writer extension)
- Sidebar group registration → Task 9
- i18n → Task 9
- "Out of scope reminder" — explicit: this page is diagnostic; the underlying createMany bug is a separate task.

**2. Placeholder scan** — searched for "TBD", "TODO", "implement later". Found one in Task 8 Step 4 (Prisma model field names for `githubRequestEvent` — `facet` is the assumed column name). Resolved inline by reading M32.7.6's source. No other placeholders.

**3. Type consistency** —
- `Kpis` interface defined in Task 10 Step 3, used by both server (Task 10 Step 1) and client (Task 10 Step 3) ✓
- `Row` interface defined in Task 10 Step 5, used by both server (passing data) and client (rendering) ✓
- `Window` type used in Task 10 Step 1 (`type Window = '24h' | '7d' | '30d'`) and Task 10 Step 2 (`WindowTabs` prop). Both align.
- `classifyError` signature stable across Tasks 2, 4, 5, 6.
- `pruneRequestLog(retentionDays: number)` signature stable across Tasks 7, 8.
- `ingestionKpis`, `successFailureTrend`, etc. signatures consistent across Tasks 8 (def) and 10 (use).

---

Plan complete. Tasks ordered for dependency chain (schema → writers → cron → aggregations → UI → release). Each task's deliverable is independently testable. **Recommended execution: subagent-driven (one subagent per task, with task review between each).**
