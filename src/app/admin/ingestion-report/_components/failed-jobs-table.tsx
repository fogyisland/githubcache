import type { ReactElement } from 'react';
import { getTranslations } from 'next-intl/server';
import { AdminTable, type AdminColumn } from '@/app/admin/_components/admin-table';
import { formatDateTime } from '@/lib/format/datetime';
import type { TimezoneId } from '@/lib/timezone/registry';
import type { FailedJobRow } from '@/lib/reports/ingestion-report';

interface Props {
  rows: FailedJobRow[];
  total: number;
  tz: TimezoneId;
  skip: number;
  take: number;
  basePath: string;
}

/**
 * M35 — paginated table of failed refresh jobs in the window.
 * lastError is truncated to 80 chars to keep the table scannable.
 */
export async function FailedJobsTable({
  rows,
  total,
  tz,
  skip,
  take,
  basePath,
}: Props): Promise<ReactElement> {
  const t = await getTranslations('admin.ingestion-report.failedJobs.table');
  const tCommon = await getTranslations('admin.ingestion-report');
  const columns: AdminColumn<FailedJobRow>[] = [
    { key: 'owner', header: t('owner'), render: (r) => r.owner },
    { key: 'name', header: t('name'), render: (r) => r.name },
    { key: 'attempts', header: t('attempts'), align: 'right', render: (r) => r.attempts },
    { key: 'lastError', header: t('lastError'), render: (r) => truncate(r.lastError, 80) },
    { key: 'updatedAt', header: t('updatedAt'), render: (r) => formatDateTime(r.updatedAt, tz) },
  ];
  return (
    <div className="ghc-admin-table-section">
      <h2 className="mb-3 text-lg font-semibold">{tCommon('failedJobs.heading')}</h2>
      <AdminTable
        columns={columns}
        rows={rows}
        emptyTitle={tCommon('failedJobs.empty')}
        ariaLabel={tCommon('failedJobs.heading')}
        pagination={{ total, limit: take, offset: skip, basePath }}
      />
    </div>
  );
}

function truncate(s: string | null, max: number): string {
  if (s === null) return '';
  return s.length > max ? `${s.slice(0, max)}…` : s;
}
