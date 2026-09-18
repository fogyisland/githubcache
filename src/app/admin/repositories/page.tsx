import type { ReactElement } from 'react';
import { getTranslations } from 'next-intl/server';
import {
  computeNextRefreshAt,
  getRepositoriesSummary,
  listRepositories,
} from '@/lib/db/repositories';
import { AdminPageHeader } from '@/app/admin/_components/admin-page-header';
import { AdminKpiCard } from '@/app/admin/_components/admin-kpi-card';
import { AdminPagination } from '@/app/admin/_components/admin-pagination';
import { AdminTable, type AdminColumn } from '@/app/admin/_components/admin-table';
import { AdminStatusChip } from '@/app/admin/_components/admin-status-chip';
import { formatDateTime } from '@/lib/format/datetime';
import { env } from '@/lib/config/env';
import { resolveRequestTimezone } from '@/lib/timezone/resolve';

type RepoRow = Awaited<ReturnType<typeof listRepositories>>['rows'][number];

const PAGE_SIZE_DEFAULT = 25;
const PAGE_SIZE_MAX = 200;

/**
 * Admin → Imported Nodes page ("已入库节点"). Lists every row in
 * `repositories` so operators can audit which GitHub repos have been
 * pulled into the cache, in what state, and when last refreshed.
 *
 * Mirrors /admin/api-keys: AdminPageHeader + AdminTable + AdminPagination.
 *
 * Post-M31 the `repositories` table only holds rows with a successful
 * GitHub fetch (200/304). Cache misses no longer create stub rows, and
 * 404/410/403 failures write to `refresh_jobs` + the audit log — not to
 * `repositories`. The fetch-status filter chip is therefore gone;
 * `fetchStatus` should always be 'ok' on rows rendered here.
 *
 * Each row's owner/name is a link to the admin-side detail page at
 * `/admin/repositories/[owner]/[name]` — that page renders the cached
 * row state, refresh history, and audit trail for that repo. The public
 * `/repo/[owner]/[name]` page is still reachable via the footer link.
 *
 * M36.x — added the summary KPI row above the table (total / ingested-24h
 * / updated-24h / failed-24h) and a "Next refresh" column that runs the
 * pure `computeNextRefreshAt` helper against each row's per-facet
 * timestamps. Pure helpers + `Promise.all` so the KPI fetch and the
 * table fetch run concurrently.
 */
export default async function AdminRepositoriesPage({
  searchParams,
}: {
  searchParams: Promise<{ limit?: string; offset?: string }>;
}): Promise<ReactElement> {
  const sp = await searchParams;
  const t = await getTranslations('admin.repositories');
  const tPag = await getTranslations('admin.common.pagination');

  // M28 — admin tables use the user's TZ via the shared formatter
  // (CLAUDE.md: do NOT use `d.toISOString().slice(...)` for
  // user-facing dates — that pattern is reserved for machine APIs).
  const userTz = await resolveRequestTimezone({});

  const rawLimit = Number(sp.limit ?? PAGE_SIZE_DEFAULT);
  const rawOffset = Number(sp.offset ?? 0);
  const limit = Number.isFinite(rawLimit)
    ? Math.min(PAGE_SIZE_MAX, Math.max(1, rawLimit))
    : PAGE_SIZE_DEFAULT;
  const offset = Number.isFinite(rawOffset) ? Math.max(0, rawOffset) : 0;

  // No `fetchStatus` filter — post-M31 every row in `repositories` has
  // fetchStatus='ok' (failures are recorded in refresh_jobs + audit).
  // `?status=...` in the URL is silently ignored for backward compatibility.
  //
  // M36.x — fire the summary KPIs in parallel with the page query.
  // Promise.all keeps the critical path to whichever query is slower;
  // getRepositoriesSummary is 4 indexed COUNT queries on the same
  // connection as listRepositories, so they don't contend.
  const [{ rows: repos, total }, summary] = await Promise.all([
    listRepositories({ skip: offset, take: limit }),
    getRepositoriesSummary(24),
  ]);

  // Per-facet cadence hours are the env-tunable scheduler values that
  // drive the sweeps in src/lib/scheduler/sweep.ts. We use the same
  // numbers here so the "Next refresh" column's prediction matches
  // the sweep's actual behaviour.
  const cadences = {
    core: env.SCHEDULER_CORE_SWEEP_HOURS,
    releases: env.SCHEDULER_RELEASES_SWEEP_HOURS,
    branches: env.SCHEDULER_BRANCHES_SWEEP_HOURS,
  };

  const columns: AdminColumn<RepoRow>[] = [
    {
      key: 'owner',
      header: t('list.column.owner'),
      render: (r) => <code className="ghc-admin-mono">{r.owner}</code>,
    },
    {
      key: 'name',
      header: t('list.column.name'),
      render: (r) => <code className="ghc-admin-mono">{r.name}</code>,
    },
    {
      key: 'status',
      header: t('list.column.status'),
      render: (r) => (
        <AdminStatusChip variant={r.fetchStatus === 'ok' ? 'ok' : 'warn'}>
          {t(`status.${r.fetchStatus}` as 'status.ok')}
        </AdminStatusChip>
      ),
    },
    {
      key: 'lastFetched',
      header: t('list.column.lastFetched'),
      render: (r) =>
        r.lastFetchedAt ? formatDateTime(r.lastFetchedAt, userTz) : t('list.never'),
    },
    {
      // M36.x — pure-function projection of each row's per-facet
      // timestamps + the env cadence values. Earliest across the three
      // facets is the repo's overall next refresh (releases/branches
      // are 24h, core is 168h so the releases/branches facets usually
      // win). When all three facet timestamps are NULL, render the
      // em-dash placeholder (no facet has ever been touched).
      key: 'nextRefresh',
      header: t('list.column.nextRefresh'),
      render: (r) => {
        const next = computeNextRefreshAt(r, cadences);
        if (!next.at) return <span className="ghc-admin-muted">{t('list.dash')}</span>;
        return formatDateTime(next.at, userTz);
      },
    },
    {
      key: 'error',
      header: t('list.column.error'),
      render: (r) =>
        r.fetchError ? (
          <span className="ghc-admin-error-cell" title={r.fetchError}>
            {r.fetchError.length > 60 ? `${r.fetchError.slice(0, 60)}…` : r.fetchError}
          </span>
        ) : (
          <span className="ghc-admin-muted">{t('list.dash')}</span>
        ),
    },
  ];

  return (
    <div className="ghc-admin-page">
      <AdminPageHeader
        breadcrumb={[
          { label: t('breadcrumbAdmin'), href: '/admin' },
          { label: t('breadcrumbRepositories') },
        ]}
        title={t('title')}
        description={t('description')}
      />

      <p className="ghc-admin-audit-note">{t('auditNote')}</p>

      {/* M36.x — summary KPI row. data-testid anchors the test slice
          that picks the summary block off the page (before the table).
          The 4 cards use AdminKpiCard's locale-grouping toLocaleString
          so 12345 → "12,345" out of the box; no extra formatter. */}
      <div
        className="ghc-admin-kpi-row"
        data-testid="repositories-summary"
      >
        <AdminKpiCard
          label={t('summary.totalLabel')}
          value={summary.total}
          hint={t('summary.totalHint', { count: summary.total })}
        />
        <AdminKpiCard
          label={t('summary.ingested24hLabel')}
          value={summary.ingestedLast24h}
          hint={t('summary.ingested24hHint', { count: summary.ingestedLast24h })}
        />
        <AdminKpiCard
          label={t('summary.updated24hLabel')}
          value={summary.updatedLast24h}
          hint={t('summary.updated24hHint', { count: summary.updatedLast24h })}
        />
        <AdminKpiCard
          label={t('summary.failed24hLabel')}
          value={summary.failedLast24h}
          hint={t('summary.failed24hHint', { count: summary.failedLast24h })}
          tone={summary.failedLast24h > 0 ? 'negative' : 'default'}
        />
      </div>

      <AdminTable<RepoRow>
        columns={columns}
        rows={repos}
        rowHref={(r) => `/admin/repositories/${r.owner}/${r.name}`}
        emptyTitle={t('list.empty.title')}
        emptyDescription={t('list.empty.description')}
        ariaLabel={t('list.ariaLabel')}
      />
      <AdminPagination
        basePath="/admin/repositories"
        offset={offset}
        limit={limit}
        total={total}
        rowsOnPage={repos.length}
        label={tPag('showing', {
          start: total === 0 ? 0 : offset + 1,
          end: offset + repos.length,
          total,
        })}
      />
    </div>
  );
}