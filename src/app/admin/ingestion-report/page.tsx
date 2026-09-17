import type { ReactElement } from 'react';
import { getTranslations } from 'next-intl/server';
import { requireAdmin } from '@/lib/auth/require-admin';
import { resolveRequestTimezone } from '@/lib/timezone/resolve';
import {
  ingestionKpis,
  successFailureTrend,
  failureCausesByKind,
  githubStatusTrend,
  facetPullTrend,
  failedJobsList,
} from '@/lib/reports/ingestion-report';
import { AdminPageHeader } from '@/app/admin/_components/admin-page-header';
import { KpiCards } from './_components/kpi-cards';
import { SuccessFailureChart } from './_components/success-failure-chart';
import { FailureCausesChart } from './_components/failure-causes-chart';
import { GithubStatusChart } from './_components/github-status-chart';
import { FacetPullChart } from './_components/facet-pull-chart';
import { FailedJobsTable } from './_components/failed-jobs-table';

/**
 * Admin → Ingestion report (M35).
 *
 * Shows scheduler health over the last 7 days: 4 KPIs (jobs done,
 * jobs failed, our 5xx, GitHub 5xx), 4 charts (success/failure trend,
 * failure causes, GitHub upstream status, per-facet pull volume), and
 * a paginated table of failed jobs.
 *
 * All aggregations run in parallel via Promise.all. Page is fixed to
 * last 7 days for v1 (window switcher deferred per add-on in T9
 * reviewer flag; can be wired as `?window=24h` in a future iteration).
 *
 * Admin-only because it surfaces GitHub upstream error patterns and
 * failure details that operators don't need.
 */
const WINDOW_MS = 7 * 24 * 60 * 60_000;
const BUCKET_MS = 24 * 60 * 60_000; // daily buckets for 7d window
const PAGE_SIZE = 25;

export default async function AdminIngestionReportPage(): Promise<ReactElement> {
  const t = await getTranslations('admin.ingestion-report');

  // Auth gate — admin only
  const { user } = await requireAdmin();
  const tz = await resolveRequestTimezone({ dbValue: user.timezone });

  const now = new Date();
  const from = new Date(now.getTime() - WINDOW_MS);

  const [kpis, successFailure, failureCauses, githubStatus, facetPull, failedJobs] =
    await Promise.all([
      ingestionKpis({ from, to: now }),
      successFailureTrend({ from, to: now, bucketMs: BUCKET_MS }),
      failureCausesByKind({ from, to: now, topN: 10 }),
      githubStatusTrend({ from, to: now, bucketMs: BUCKET_MS }),
      facetPullTrend({ from, to: now, bucketMs: BUCKET_MS }),
      failedJobsList({ from, to: now, skip: 0, take: PAGE_SIZE }),
    ]);

  return (
    <div className="ghc-admin-page">
      <AdminPageHeader
        breadcrumb={[
          { label: t('breadcrumb.admin'), href: '/admin' },
          { label: t('breadcrumb.page') },
        ]}
        title={t('title')}
        description={t('description')}
      />
      <KpiCards kpis={kpis} />
      <div className="mt-6 grid grid-cols-1 gap-4 lg:grid-cols-2">
        <SuccessFailureChart data={successFailure} tz={tz} bucketMs={BUCKET_MS} />
        <FailureCausesChart data={failureCauses} />
        <GithubStatusChart data={githubStatus} tz={tz} bucketMs={BUCKET_MS} />
        <FacetPullChart data={facetPull} tz={tz} bucketMs={BUCKET_MS} />
      </div>
      <div className="mt-6">
        <FailedJobsTable
          rows={failedJobs.rows}
          total={failedJobs.total}
          tz={tz}
          skip={0}
          take={PAGE_SIZE}
          basePath="/admin/ingestion-report"
        />
      </div>
    </div>
  );
}
