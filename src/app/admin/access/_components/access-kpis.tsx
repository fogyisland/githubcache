import type { ReactElement } from 'react';
import { getTranslations } from 'next-intl/server';
import { AdminKpiCard } from '@/app/admin/_components/admin-kpi-card';
import type { AccessSummary } from '@/lib/reports/access';

interface Props {
  summary: AccessSummary;
}

/** KPI strip for /admin/access. */
export async function AccessKpis({ summary }: Props): Promise<ReactElement> {
  const t = await getTranslations('admin.access.kpi');
  return (
    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
      <AdminKpiCard label={t('totalRequests')} value={summary.total} />
      <AdminKpiCard label={t('uniqueIps')} value={summary.uniqueIps} />
      <AdminKpiCard
        label={t('cacheHitRate')}
        value={`${(summary.hitRate * 100).toFixed(1)}%`}
      />
      <AdminKpiCard
        label={t('avgLatency')}
        value={`${Math.round(summary.avgDurationMs)} ms`}
      />
      <AdminKpiCard
        label={t('authenticated')}
        value={summary.authenticated}
      />
      <AdminKpiCard
        label={t('anonymous')}
        value={summary.anonymous}
      />
      <AdminKpiCard
        label={t('errors')}
        value={summary.errors}
        tone={summary.errors > 0 ? 'negative' : 'positive'}
      />
    </div>
  );
}
