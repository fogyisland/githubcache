# M35 — `/admin/ingestion-report` Ingestion Diagnostic Center + Query Error Log

> Spec written 2026-09-17, status **DRAFT — awaiting user review**.

## Goal

Operators need a single page to diagnose **why ingestion is failing or succeeding poorly**, without grep-ing through pino logs. Concretely:

1. **See** how many refresh jobs succeeded vs. failed in any time window (24h / 7d / 30d)
2. **See** the distribution of failure causes (categorised top-N)
3. **See** GitHub upstream status-code distribution
4. **See** per-facet pull trend (core / releases / branches) — reused from M32.7.6 chart
5. **See** the most recent failed jobs in one table with their full `lastError` text, clickable through to the repo detail page

Also closes the gap that M32.7.6's `request_log` table doesn't capture the `lastError` for failed queries — currently you can see `statusCode=503` but not **why**.

## Non-goals

- No retry / re-enqueue button (out of scope; would conflict with scheduler's existing lease semantics)
- No alerting (webhook email notification already covers critical failures)
- No per-token drill-down charts (use existing `/admin/github-tokens` page)
- No i18n for the new page initially — English only; mirrored to zh later if usage warrants
- No raw `request_log` browser (use existing `/admin/queries` page)

## Route & nav

- **Path**: `/admin/ingestion-report`
- **Sidebar group**: Dashboard (per user answer)
- **Auth**: admin (existing `requireAdmin` middleware — no new gating)
- **i18n keys**: extend `messages/{en,zh}.json` under `admin.shell.sections.dashboard` → `ingestionReport` label + `admin.ingestionReport.*` namespace

## Architecture

### Data sources (no new tables except 2 columns)

| Source | What we read | Window filter |
|---|---|---|
| `refresh_jobs` | success/failure counts + lastError + facet breakdown | `updatedAt >= from AND updatedAt < to` |
| `github_request_events` | GitHub API status-code distribution + per-facet trend | `occurredAt >= from AND occurredAt < to` |
| `request_log` (extended) | query-level statusCode + cacheHit + **NEW `lastError` + `errorKind`** | `createdAt >= from AND createdAt < to` |

`refresh_jobs` and `github_request_events` are **read-only**. We only extend `request_log`.

### Schema change (single migration)

```sql
-- 20260917120000_add_request_log_error
ALTER TABLE request_log
  ADD COLUMN last_error TEXT NULL,
  ADD COLUMN error_kind VARCHAR(64) NULL;
ALTER TABLE request_log
  ADD INDEX idx_request_log_error_kind (error_kind, created_at);
```

This is a **forward migration** — the 1.0 schema-freeze note applies only to drift cleanup, not to legitimate schema additions (per `feedback_no_legacy_migration_backfill.md`). Confirmed by reading the rule.

`last_error` is nullable (existing rows + 2xx queries stay null).
`error_kind` is a short tag — see the taxonomy below. Indexed because the "top error kinds" chart groups by this column.

### Error kind taxonomy

`error_kind` is a closed enum stored as VARCHAR(64) but enforced by Zod on the writer side. Source-of-truth:

```ts
// src/lib/db/request-log.ts (extended)
export const ERROR_KIND = {
  // GitHub upstream errors (from API response status)
  GITHUB_NOT_FOUND:        'github_not_found',        // 404
  GITHUB_FORBIDDEN:         'github_forbidden',        // 403
  GITHUB_RATE_LIMITED:      'github_rate_limited',     // 429 / secondary rate limit
  GITHUB_SERVER_ERROR:      'github_server_error',     // 5xx
  GITHUB_TIMEOUT:           'github_timeout',          // ETIMEDOUT / ECONNRESET
  // Pool / token errors
  NO_TOKENS:                'no_tokens',               // pool empty
  TOKEN_INVALID:            'token_invalid',           // 401 from GitHub
  // Cache write errors (the user's createMany Transaction failed!)
  PRISMA_WRITE:             'prisma_write',            // createMany / $transaction failed
  PRISMA_UNIQUE:            'prisma_unique',           // P2002 unique constraint
  PRISMA_OVERFLOW:          'prisma_overflow',         // VARCHAR/INT overflow
  // Request-level errors
  RATE_LIMITED_API_KEY:     'rate_limited_api_key',    // per-key 429
  UNAUTHORIZED:             'unauthorized',            // missing/bad API key
  FORBIDDEN:                'forbidden',               // disabled API key
  BAD_REQUEST:              'bad_request',             // 400 invalid owner/name
  // Fallback
  UNKNOWN:                  'unknown',
} as const;
```

Writers pick the kind based on the error source. Examples:
- `src/lib/cache/write.ts` `catch` around `prisma.$transaction` → catch Prisma errors (`e.code === 'P2002'` → `PRISMA_UNIQUE`; `e.message.includes('Transaction failed')` or `e.code === 'P2034'` → `PRISMA_WRITE`; `e.message.includes('Data too long')` → `PRISMA_OVERFLOW`)
- `src/lib/github/refresh-one.ts` HTTP error response → map status to `GITHUB_*`
- `src/app/api/v1/repos/[owner]/[name]/route.ts` 4xx/5xx responses → `RATE_LIMITED_API_KEY` / `NOT_FOUND` / etc.

### Retention

**7-day rolling** for `request_log.error`-bearing rows. Reuse the cron pattern from M32.7.6 (`PRUNE_GITHUB_REQUEST_EVENTS_INTERVAL_MS`):

```ts
// New env in src/lib/config/env.ts:
//   PRUNE_REQUEST_LOG_INTERVAL_MS  default 1h
//   REQUEST_LOG_RETENTION_DAYS     default 7
// Behavior: delete WHERE last_error IS NOT NULL AND created_at < NOW() - 7 days.
// Only deletes the error rows (the high-volume 200/304 rows keep their
// existing behavior — they're cheap, 7 days is plenty for trend analysis,
// and we don't need to query them past 7 days for the report).
```

Why only error rows: success rows are not used by M35 (trend uses `refresh_jobs`, not `request_log`). Keeping the cleanup scoped prevents accidentally deleting audit-trail data that other features might rely on.

`refresh_jobs` rows are **not** cleaned up — they're operator audit trail, low volume, and the dashboard filters by `updatedAt` at query time.

## Page structure

```
/admin/ingestion-report
├── AdminPageHeader (title "Ingestion Report", subtitle, window tabs)
├── <window tabs>  24h · 7d · 30d  (default 24h)
├── <KPI row>      4 cards:
│   ├── Refresh jobs done (count + delta vs prev window)
│   ├── Refresh jobs failed (count + delta + failure-rate %)
│   ├── Queries (request_log rows) 5xx (count + delta)
│   └── GitHub upstream 5xx rate (count + rate %)
├── <Chart grid 2x2>
│   ├── Success/failure trend (stacked bar, hourly for 24h, daily for 7d/30d)
│   ├── Failure causes top-N (horizontal bar, error_kind)
│   ├── GitHub upstream status codes (stacked area, 200 / 304 / 4xx / 5xx)
│   └── Per-facet pull trend (3-line, reuse github-request-volume-chart)
└── <Failed jobs table>
    ├── Filters: error_kind dropdown, free-text search on owner/name/lastError
    ├── Columns: when | repo (link) | error_kind chip | lastError (truncated 80) | attempts
    ├── Pagination: 25 per page, skip/take
    └── Empty state: "No failed jobs in this window"
```

Window tabs set a `?window=24h|7d|30d` query param. Server component reads it, computes `from`/`to`, passes to all 4 chart data loaders + the table.

## Implementation files

| File | Action | Purpose |
|---|---|---|
| `prisma/schema.prisma` | modify | Add `lastError String? @db.Text @map("last_error")` and `errorKind String? @db.VarChar(64) @map("error_kind")` to `RequestLog` model |
| `prisma/migrations/20260917120000_add_request_log_error/migration.sql` | create | ALTER TABLE for both columns + index |
| `src/lib/db/request-log.ts` | modify | Add `errorKind?` and `lastError?` to `RecordRequestArgs`; export `ERROR_KIND` constant + `classifyError(error, statusCode)` helper |
| `src/lib/db/request-log.test.ts` (new) | create | TDD: classifyError returns the right kind for each error type |
| `src/lib/cache/write.ts` | modify | Wrap each `prisma.$transaction` / `createMany` in try/catch; on failure, call `recordRequest(...)` with `errorKind = PRISMA_WRITE` (or subclass), then re-throw |
| `src/lib/cache/write-error.test.ts` (new) | create | TDD: writeRepoMetadata failure writes a request_log row with `errorKind = 'prisma_write'` and `lastError` = the Prisma error message |
| `src/app/api/v1/repos/[owner]/[name]/route.ts` | modify | On each 4xx/5xx recordRequest call, add `errorKind` + `lastError` (extracted from `result.error` for not_found, etc.) |
| `src/lib/jobs/refresh-one.ts` | modify | On GitHub fetch failure, write a request_log row with `errorKind = GITHUB_*` |
| `src/lib/reports/ingestion-report.ts` (new) | create | Aggregations: successFailureTrend, failureCausesByKind, githubStatusTrend, facetPullTrend, failedJobsList, kpis |
| `src/lib/reports/ingestion-report.test.ts` (new) | create | TDD: each aggregation against seeded data |
| `src/lib/scheduler/tick.ts` | modify | Add prune step: every `PRUNE_REQUEST_LOG_INTERVAL_MS`, delete `request_log WHERE error_kind IS NOT NULL AND created_at < NOW() - REQUEST_LOG_RETENTION_DAYS` |
| `src/lib/scheduler/prune-request-log.test.ts` (new) | create | TDD: rows older than 7 days with `error_kind IS NOT NULL` are deleted; rows within window kept; success rows (`error_kind IS NULL`) are NOT touched |
| `src/lib/config/env.ts` | modify | Add `PRUNE_REQUEST_LOG_INTERVAL_MS` and `REQUEST_LOG_RETENTION_DAYS` Zod schemas with defaults |
| `src/lib/config/env.test.ts` | modify | Tests for new env vars |
| `src/app/admin/ingestion-report/page.tsx` (new) | create | Server component; reads `?window=` param; loads KPIs + 4 chart data + failed jobs; passes to client components |
| `src/app/admin/ingestion-report/_components/window-tabs.tsx` (new) | create | 24h/7d/30d tabs, sets `?window=` query param, default 24h |
| `src/app/admin/ingestion-report/_components/kpi-cards.tsx` (new) | create | 4 cards with delta arrows |
| `src/app/admin/ingestion-report/_components/success-failure-trend.tsx` (new) | create | Stacked bar chart, recharts |
| `src/app/admin/ingestion-report/_components/failure-causes-chart.tsx` (new) | create | Horizontal bar chart, top-N |
| `src/app/admin/ingestion-report/_components/github-status-chart.tsx` (new) | create | Stacked area, 200/304/4xx/5xx |
| `src/app/admin/ingestion-report/_components/facet-pull-trend.tsx` (new) | create | Wrapper around existing `github-request-volume-chart.tsx` |
| `src/app/admin/ingestion-report/_components/failed-jobs-table.tsx` (new) | create | AdminTable with filters, link to repo detail, paginated |
| `src/app/admin/ingestion-report/page.test.tsx` (new) | create | Snapshot test for empty state + populated state |
| `src/app/admin/_components/admin-sidebar.tsx` | modify | Register `ingestion-report` slug under `Dashboard` group |
| `messages/en.json` + `messages/zh.json` | modify | Add `admin.shell.sections.dashboard.ingestionReport` label + `admin.ingestionReport.*` namespace |

## Out-of-scope reminder

The `createMany Transaction failed` you reported is **the very symptom this page surfaces**. Once shipped, that error appears as:

- A spike in `github_status_chart` at 5xx (if GitHub-side) OR a row in `failed-jobs-table` with `errorKind = PRISMA_WRITE` and `lastError = "Invalid prisma.repoBranch.createMany() invocation: Transaction failed..."`

The page is **diagnostic** — it doesn't fix the underlying bug. If after seeing the table you conclude the issue is, e.g., a unique-constraint collision or VARCHAR overflow, the fix is a separate task.

## Quality gates

All three must pass before merge:
- `npm run typecheck` — 0 errors
- `npm run lint` — 0 new errors (baseline: 132)
- `npm test` — 0 new failures (baseline: ~29 pre-existing, all unrelated to M35)

## Test strategy (TDD order)

1. `classifyError` (pure function) — RED → GREEN
2. `prune-request-log` — RED → GREEN (test DB row deletion behaviour)
3. `cache-write error path` — RED → GREEN (writeRepoMetadata failure → request_log row)
4. `ingestion-report aggregations` — RED → GREEN (one test per query, against seeded data)
5. Page render — snapshot test only, no interaction

No new dependencies (recharts already in package.json).

## Risks

1. **`refresh_jobs` volume is high** — aggregations on 24h/7d might be slow. Mitigation: add index `idx_refresh_jobs_updated_at` if not already present; check with `EXPLAIN`.
2. **`request_log` write amplification** — adding 2 columns doesn't add a write, but we now also write error rows on cache-write failure (which previously silently failed). Mitigation: `recordRequest` already returns Promise (fire-and-forget via `void`), so it doesn't block the write path.
3. **i18n parity** — both en.json and zh.json must be updated together (existing `i18n-coverage.test.ts` enforces this).

## Open questions for user review

1. **Is the page location right?** Dashboard group — confirms earlier answer.
2. **Is "only error rows" the right cleanup scope?** Confirmed during brainstorm — preserves success-row audit trail for any future feature.
3. **Should `RATE_LIMITED_API_KEY` and `GITHUB_RATE_LIMITED` be the same kind?** They're different layers (API key quota vs GitHub quota). Kept separate intentionally.

## Deployment checklist

Same as M34.x deploy. No new env var is **required** (both have defaults), but operator should set `PRUNE_REQUEST_LOG_INTERVAL_MS=3600000` (1h) explicitly for clarity. Add to RELEASE.md update.
